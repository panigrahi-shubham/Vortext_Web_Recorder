// Local side-panel server: one static HTML page + JSON API + Server-Sent Events.
// Binds to 127.0.0.1 only and rejects foreign Host headers and non-JSON posts.
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import { generate } from '../codegen/index';
import { pageClassName, slug } from '../codegen/naming';
import { formatSaveReport, saveFiles, type SaveEntry } from '../codegen/save';
import { recordingFile } from '../commands/recording';
import type { Mode, RecorderSession, ReplayState, StepPatch } from '../recorder/session';
import { makeProviders, readConfig } from '../locator-ai/config';
import type { LocatorProvider } from '../locator-ai/types';
import type { GeneratedFile, GenerateOptions } from '../types';
import { Guesser, type Guess } from '../recorder/guess';
import { learn, type Model } from '../suggest/next-step';
import { discoverModules, moduleDirectory } from '../framework/modules';
import { EditedFilesError, flowsInFolder, frameworkPreview, hostOf, listRecordings, openRecording, recordingDestination, savedFlows, saveRecording, updateRecording, type SavedRecording } from '../framework/saving';
import { runTests, type RunSelection } from '../framework/runner';
import { projectOverview, runDetail, runEvidence } from './project';
import { secretValues, type Why } from '../framework/why';
import { buildModel, stepLabels } from '../codegen/model';
import { envVarName } from '../codegen/naming';
import { reviewSteps, type Issue } from '../suggest/review';
import { redact } from '../ai/assistant';
import { AiAssistant, AiError, buildPreview, type AiTask, type Provider, type AiStatus } from '../ai/assistant';

export interface PanelOptions {
  aiAssistant?: AiAssistant; // injectable provider transport for isolated verification
  locatorProviders?: LocatorProvider[]; // for tests: used instead of the ones chosen in .env
  locatorTimeoutMs?: number;
  frameworkRoot?: string;
  module?: string;
  port: number;
  outDir: string;
  gen: GenerateOptions;
  overwrite: boolean;
  cwd: string;
  log?: (m: string) => void;
}

export interface Panel {
  url: string;
  gen: GenerateOptions;
  userNamed: boolean;
  port: number;
  save(options?: { replaceEdited?: boolean }): SaveEntry[];
  /** Load a saved test of the selected module for editing. */
  open(name: string): Promise<void>;
  files(): GeneratedFile[];
  state(): PanelState;
  close(): Promise<void>;
}

export interface RunState { running: boolean; code: number | null; output: string; /** set when more than the test in the panel ran */ group?: string; why?: (Why & { /** the steps in the panel that failed, when they are still known */ stepIds?: string[] })[] }

export interface PanelState {
  ai: AiStatus;
  editedFiles: string[];
  framework?: { modules: string[]; module: string; savedFile: string | null; recordings: SavedRecording[]; opened: { module: string; name: string; editedFiles: string[] } | null; replay: ReplayState | null; run: RunState };
  status: 'recording' | 'paused' | 'busy';
  mode: Mode;
  url: string;
  pageObject: string;
  settle: { ms: number; timedOut: boolean } | null;
  lastError: string | null;
  steps: unknown[];
  options: GenerateOptions;
  files: GeneratedFile[];
  genError: string | null;
  needsName: boolean;
  /** Steps, options or code changed since the last save. */
  unsaved: boolean;
  outDir: string;
  lastSave: { at: number; report: string } | null;
  clickStyle: string;
  guessing: { on: boolean; guesses: Guess[] };
  review: Issue[];
}

const PUBLIC = path.join(__dirname, 'public', 'index.html');

export class PortInUseError extends Error {}

export async function startPanel(session: RecorderSession, opts: PanelOptions): Promise<Panel> {
  const clients = new Set<http.ServerResponse>();
  let lastSave: PanelState['lastSave'] = null;
  const gen = { ...opts.gen };
  const codeEdits = new Map<string, string>();
  const ai = opts.aiAssistant ?? new AiAssistant();
  let locatorSearch: AbortController | null = null; // one at a time
  const knownSecrets = () => session.steps.filter(s => s.secret && s.value).map(s => s.value!);
  let selectedModule = opts.module ?? '';
  let savedFile: string | null = null;
  let recordings: SavedRecording[] = [];
  let opened: { module: string; name: string; savedAt: string; editedFiles: string[] } | null = null;
  const refreshRecordings = () => {
    try { recordings = opts.frameworkRoot && selectedModule ? listRecordings(opts.frameworkRoot, selectedModule) : []; } catch { recordings = []; }
  };
  refreshRecordings();
  // Saved tests are read again only when they may have changed.
  let learned: { key: string; model: Model } | null = null;
  const forget = () => { learned = null; };
  const model = (): Model => {
    const host = hostOf(session.steps[0]?.page.url) ?? '';
    const key = `${selectedModule} ${host}`;
    if (learned?.key !== key) {
      let flows: Parameters<typeof learn>[0] = [];
      try { flows = opts.frameworkRoot ? savedFlows(opts.frameworkRoot, selectedModule, host) : flowsInFolder(path.join(opts.outDir, 'recordings'), host); } catch { /* the page alone still gives guesses */ }
      learned = { key, model: learn(flows) };
    }
    return learned.model;
  };
  const guesser = new Guesser(session, model, () => broadcast());
  let run: RunState = { running: false, code: null, output: '' };
  let savedCode: string | null = null; // the files as they were at the last save
  const codeKey = () => { try { return JSON.stringify([gen.flowName, files().map((f) => [f.path, f.content])]); } catch { return null; } };
  // The steps of the saved test as its numbered comments, so that a failure can point at the step in the panel.
  let savedLabels: { file: string; labels: ReturnType<typeof stepLabels> } | null = null;
  const rememberLabels = () => { savedLabels = savedFile ? { file: savedFile, labels: stepLabels(session.steps, gen) } : null; };
  /** Passwords are never saved. A run started here gets the ones typed in this session; `missing` have no value at all. */
  const secretsForRun = () => {
    const env: Record<string, string> = {};
    const missing: { name: string; stepId: string }[] = [];
    for (const [key, step] of buildModel(session.steps, gen).secretSteps) {
      const name = envVarName(key);
      if (process.env[name]) continue;
      if (step.value) env[name] = step.value;
      else missing.push({ name, stepId: step.id });
    }
    return { env, missing };
  };
  const api = { gen, userNamed: false } as Panel;
  const log = opts.log ?? (() => {});
  const debugDirectory = opts.frameworkRoot ? path.join(opts.frameworkRoot, '.tmp', 'recorder-debug') : path.join(opts.outDir, 'assets');

  /** Until the test has a name of its own the code is only a preview: it cannot be saved or edited. */
  const needsName = () => {
    if (!opts.frameworkRoot || !selectedModule) return false;
    try { recordingDestination(opts.frameworkRoot, selectedModule, gen.flowName); return false; } catch { return true; }
  };
  const generatedFiles = (): GeneratedFile[] => opts.frameworkRoot && selectedModule && !needsName()
    ? frameworkPreview(opts.frameworkRoot, selectedModule, session.steps, gen).files
    : generate(session.steps, gen).files;
  const files = (): GeneratedFile[] => generatedFiles().map(f => ({ ...f, content: codeEdits.get(f.path) ?? f.content }));

  // Secret values stay in this process: the panel only needs to know that a value exists.
  const publicSteps = () => session.steps.map((s) => (s.secret ? { ...s, value: undefined } : s));
  const withoutSecrets = (text: string | null) => knownSecrets().reduce((t, secret) => t?.split(secret).join('***') ?? null, text);

  const state = (): PanelState => {
    const page = session.currentPage();
    const url = page && !page.isClosed() ? page.url() : '';
    let genFiles: GeneratedFile[] = [];
    let genError: string | null = null;
    let review: Issue[] = [];
    try {
      genFiles = files();
    } catch (e) {
      genError = e instanceof Error ? e.message : String(e);
    }
    // on its own: what is worth checking in the steps does not depend on the code
    try { review = reviewSteps(session.steps, secretsForRun().missing); } catch { /* genError says what is wrong */ }
    return {
      ai: ai.status(),
      editedFiles: [...codeEdits.keys()],
      framework: opts.frameworkRoot ? { modules: discoverModules(opts.frameworkRoot), module: selectedModule, savedFile, recordings, opened: opened && { module: opened.module, name: opened.name, editedFiles: opened.editedFiles }, replay: session.replayState ? { ...session.replayState, message: withoutSecrets(session.replayState.message) } : null, run } : undefined,
      status: session.mode === 'pause' ? 'paused' : session.busy ? 'busy' : 'recording',
      mode: session.mode,
      url,
      pageObject: url ? pageClassName(url) : '',
      settle: session.lastSettle,
      lastError: withoutSecrets(session.lastError),
      steps: publicSteps(),
      options: gen,
      files: genFiles,
      genError,
      needsName: needsName(),
      unsaved: savedCode !== null && savedCode !== codeKey(),
      outDir: opts.frameworkRoot && selectedModule ? (() => { try { return recordingDestination(opts.frameworkRoot!, selectedModule, gen.flowName); } catch { return opts.outDir; } })() : path.resolve(opts.outDir),
      lastSave,
      clickStyle: session.defaultClickStyle,
      guessing: { on: guesser.on, guesses: guesser.guesses },
      review,
    };
  };

  const save = (options: { replaceEdited?: boolean } = {}): SaveEntry[] => {
    if (session.busy) throw new Error('Wait for the current recording action to finish before saving.');
    let entries: SaveEntry[];
    if (opts.frameworkRoot) {
      if (!api.userNamed) throw new Error('Enter a test case name before saving.');
      if (opened && opened.module === selectedModule && opened.name === slug(gen.flowName)) {
        const saved = updateRecording(opts.frameworkRoot, opened, session.steps, gen, { editedFiles: files(), replaceEdited: options.replaceEdited });
        savedFile = saved.file;
        entries = saved.entries;
        log(`Previous version kept in ${saved.backup}`);
      } else {
        const saved = saveRecording(opts.frameworkRoot, selectedModule, session.steps, gen, files());
        savedFile = saved.file;
        entries = saved.entries;
      }
      // from now on, saving again updates this test
      const now = openRecording(opts.frameworkRoot, selectedModule, slug(gen.flowName));
      opened = { module: now.module, name: now.name, savedAt: now.recording.savedAt, editedFiles: now.editedFiles };
      rememberLabels();
      refreshRecordings();
    } else entries = saveFiles([...files(), recordingFile(session.steps, gen)], opts.outDir, { overwrite: opts.overwrite, cwd: opts.cwd });
    lastSave = { at: Date.now(), report: formatSaveReport(entries) };
    savedCode = codeKey();
    forget();
    log('Saved:\n' + lastSave.report);
    broadcast();
    return entries;
  };

  const open = async (name: string): Promise<void> => {
    if (!opts.frameworkRoot || !selectedModule) throw new Error('Choose a module before opening a saved test.');
    const root = opts.frameworkRoot;
    const found = openRecording(root, selectedModule, name);
    const saved = found.recording.options;
    const state = saved.storageState ? path.resolve(root, saved.storageState) : undefined;
    await session.load(found.recording.steps, { viewport: saved.viewport, testIdAttr: saved.testIdAttr, storageState: state, assetsDir: path.join(found.directory, 'assets') });
    // the saved options belong to the test: keep them, so that saving changes only what was edited
    Object.assign(gen, { baseURL: undefined, coordsAsRatio: undefined, storageState: undefined, testIdAttr: undefined, stepGroupThreshold: undefined }, saved, { keepSecrets: false });
    api.userNamed = true;
    codeEdits.clear();
    savedFile = fs.existsSync(found.file) ? found.file : null;
    opened = { module: found.module, name, savedAt: found.recording.savedAt, editedFiles: found.editedFiles };
    rememberLabels();
    savedCode = found.editedFiles.length ? null : codeKey();
    run.why?.forEach((w) => { delete w.stepIds; }); // the list shows other steps now
    broadcast();
  };

  // ---- push state to panel (SSE) and to the in-page toolbar, debounced
  let timer: NodeJS.Timeout | null = null;
  function broadcast() {
    if (timer) return;
    timer = setTimeout(async () => {
      timer = null;
      const s = state();
      const payload = `event: state\ndata: ${JSON.stringify(s)}\n\n`;
      for (const c of clients) c.write(payload);
      const toolbar = JSON.stringify({ steps: session.steps.length, mode: session.mode, clickStyle: session.defaultClickStyle });
      for (const p of session.pages) {
        if (p.isClosed()) continue;
        await p.mainFrame().evaluate(`window.__tphub && window.__tphub.onState && window.__tphub.onState(${toolbar})`).catch(() => {});
      }
    }, 120);
  }
  session.on('update', broadcast);
  session.on('save-request', () => {
    void session.flushPending().then(() => save()).catch(e => log('Save failed: ' + (e instanceof Error ? e.message : String(e))));
  });
  session.on('debug-request', () => {
    session
      .debugSnapshot(debugDirectory)
      .then((f) => log('Debug snapshot written:\n  ' + f.join('\n  ')))
      .catch((e) => log('Debug snapshot failed: ' + e.message));
  });

  const readBody = (req: http.IncomingMessage): Promise<Record<string, unknown>> =>
    new Promise((resolve, reject) => {
      let raw = '';
      req.on('data', (c) => {
        raw += c;
        if (raw.length > 1e6) req.destroy();
      });
      req.on('end', () => {
        try {
          resolve(raw ? JSON.parse(raw) : {});
        } catch {
          reject(new Error('Body is not valid JSON'));
        }
      });
    });

  const json = (res: http.ServerResponse, code: number, body: unknown) => {
    res.writeHead(code, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
    res.end(JSON.stringify(body));
  };

  let port = opts.port;
  const server = http.createServer(async (req, res) => {
    try {
      const host = (req.headers.host ?? '').toLowerCase();
      if (host !== `127.0.0.1:${port}` && host !== `localhost:${port}`) {
        res.writeHead(403);
        res.end('Forbidden host');
        return;
      }
      const url = new URL(req.url ?? '/', `http://127.0.0.1:${port}`);
      const p = url.pathname;
      if (req.method === 'GET' && (p === '/' || p === '/index.html')) {
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
        res.end(fs.readFileSync(PUBLIC, 'utf8'));
        return;
      }
      if (req.method === 'GET' && p === '/events') {
        res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store', connection: 'keep-alive' });
        res.write(`event: state\ndata: ${JSON.stringify(state())}\n\n`);
        clients.add(res);
        req.on('close', () => clients.delete(res));
        return;
      }
      if (req.method === 'GET' && p === '/api/state') return json(res, 200, state());
      if (req.method === 'GET' && p === '/api/files') return json(res, 200, files());
      if (req.method === 'GET' && p.startsWith('/api/project')) {
        if (!opts.frameworkRoot) return json(res, 404, { error: 'Only a test project has saved tests and results.' });
        if (p === '/api/project') return json(res, 200, projectOverview(opts.frameworkRoot));
        const id = String(url.searchParams.get('id'));
        if (p === '/api/project/run') return json(res, 200, runDetail(opts.frameworkRoot, id));
        const kind = url.searchParams.get('kind') === 'video' ? 'video' : 'screenshot';
        const file = p === '/api/project/evidence' ? runEvidence(opts.frameworkRoot, id, Number(url.searchParams.get('test')), kind) : null;
        if (!file) return json(res, 404, { error: 'This run has no such file.' });
        res.writeHead(200, { 'content-type': kind === 'video' ? 'video/webm' : 'image/png', 'cache-control': 'no-store', ...(url.searchParams.has('save') ? { 'content-disposition': `attachment; filename="failed-test.${kind === 'video' ? 'webm' : 'png'}"` } : {}) });
        res.end(fs.readFileSync(file));
        return;
      }
      if (req.method === 'GET' && p === '/api/run/screenshot') {
        // only the picture that belongs to a failure of the last run, never a path from the request
        const shot = run.why?.[Number(url.searchParams.get('test'))]?.screenshot;
        const file = shot && opts.frameworkRoot ? path.resolve(opts.frameworkRoot, shot) : '';
        if (!file.endsWith('.png') || !fs.existsSync(file)) return json(res, 404, { error: 'No screenshot was saved for this failure.' });
        res.writeHead(200, { 'content-type': 'image/png', 'cache-control': 'no-store' });
        res.end(fs.readFileSync(file));
        return;
      }
      if (req.method === 'GET' && p === '/api/run/video') {
        const video = run.why?.[Number(url.searchParams.get('test'))]?.video;
        const file = video && opts.frameworkRoot ? path.resolve(opts.frameworkRoot, video) : '';
        if (!file.endsWith('.webm') || !fs.existsSync(file)) return json(res, 404, { error: 'No video was saved for this failure.' });
        res.writeHead(200, { 'content-type': 'video/webm', 'content-disposition': `${url.searchParams.has('save') ? 'attachment' : 'inline'}; filename="failed-test.webm"`, 'cache-control': 'no-store' });
        res.end(fs.readFileSync(file));
        return;
      }
      if (req.method !== 'POST' && req.method !== 'DELETE') return json(res, 404, { error: 'not found' });
      if (req.method === 'POST' && !(req.headers['content-type'] ?? '').includes('application/json')) return json(res, 415, { error: 'send application/json' });
      const body = req.method === 'POST' ? await readBody(req) : {};
      if (session.replayState?.status === 'running' && !['/api/replay', '/api/modules'].includes(p) && !p.startsWith('/api/ai/')) throw new Error('The saved steps are being replayed. Stop the replay first.');
      const duplicate = /^\/api\/step\/([\w-]+)\/duplicate$/.exec(p);
      if (duplicate && req.method === 'POST') return json(res, session.duplicateStep(duplicate[1]) ? 200 : 404, state());
      const suggestFor = /^\/api\/step\/([\w-]+)\/suggest-locator$/.exec(p);
      if (suggestFor && req.method === 'POST') {
        if (locatorSearch) throw new Error('Vortex is already looking for a locator. Wait for it, or cancel it.');
        const config = readConfig(opts.frameworkRoot ?? opts.cwd);
        const search = (locatorSearch = new AbortController());
        res.on('close', () => search.abort()); // the panel was closed or reloaded
        try {
          const found = await session.suggestLocator(suggestFor[1], { providers: opts.locatorProviders ?? makeProviders(config), signal: search.signal, timeoutMs: opts.locatorTimeoutMs });
          return json(res, 200, { ...found, notes: [...config.problems, ...found.notes], locators: found.locators.map(({ code, score, reason, source }) => ({ code, score, reason, source })) });
        } finally {
          locatorSearch = null;
        }
      }
      const useLocator = /^\/api\/step\/([\w-]+)\/use-locator$/.exec(p);
      if (useLocator && req.method === 'POST') {
        await session.useLocator(useLocator[1], Number(body.index));
        return json(res, 200, state());
      }
      const restore = /^\/api\/step\/([\w-]+)\/restore$/.exec(p);
      if (restore && req.method === 'POST') return json(res, session.restoreStep(restore[1]) ? 200 : 404, state());
      const stepMatch = /^\/api\/step\/([\w-]+)(\/move)?$/.exec(p);
      if (stepMatch && req.method === 'DELETE') return json(res, session.deleteStep(stepMatch[1]) ? 200 : 404, state());
      if (stepMatch && stepMatch[2]) return json(res, session.moveStep(stepMatch[1], Number(body.to)) ? 200 : 404, state());
      if (stepMatch) return json(res, session.updateStep(stepMatch[1], body as StepPatch) ? 200 : 404, state());
      switch (p) {
        case '/api/suggest-locator/cancel':
          locatorSearch?.abort();
          return json(res, 200, {});
        case '/api/ai/configure': {
          const settings=ai.configure({enabled:body.enabled===true,provider:String(body.provider) as Provider,model:String(body.model ?? ''),baseUrl:String(body.baseUrl ?? ''),apiKey:typeof body.apiKey==='string'?body.apiKey:undefined,maxOutputTokens:Number(body.maxOutputTokens ?? 1024),maxRequests:Number(body.maxRequests ?? 20)});
          broadcast();return json(res,200,{ai:settings});
        }
        case '/api/ai/clear':
          ai.clear();broadcast();return json(res,200,{ai:ai.status()});
        case '/api/ai/preview': {
          const file=files().find(f => f.path===body.file);
          if(!file)throw new AiError('Select a generated file to discuss.');
          if(!/\.(ts|json)$/.test(file.path))throw new AiError('Select a TypeScript or JSON file for AI assistance.');
          const preview=ai.mask(buildPreview(String(body.task) as AiTask,file,String(body.note ?? ''),run.output,knownSecrets()),knownSecrets());
          return json(res,200,{preview,file:file.path,ai:ai.status()});
        }
        case '/api/ai/ask': {
          const pending=ai.ask(String(body.task) as AiTask,ai.mask(String(body.preview ?? ''),knownSecrets()),body.approved===true);
          broadcast();
          try {return json(res,200,{result:await pending,ai:ai.status()});}
          finally {broadcast();}
        }
        case '/api/code': {
          const file = String(body.path);
          if (needsName()) throw new Error('Give the test a name first, then edit its code.');
          if (!generatedFiles().some(f => f.path === file) || !/\.(ts|json)$/.test(file) || typeof body.content !== 'string') throw new Error('Choose a generated TypeScript or JSON file to edit.');
          api.userNamed = true; // freeze the current name while manual source edits are active
          codeEdits.set(file, body.content);
          broadcast();
          return json(res, 200, state());
        }
        case '/api/code/reset':
          codeEdits.clear();
          broadcast();
          return json(res, 200, state());
        case '/api/recordings/open':
          await open(String(body.name));
          return json(res, 200, state());
        case '/api/replay':
          if (body.action === 'stop') session.cancelReplay();
          // runs in the background: progress arrives through /events
          else await Promise.race([session.replayLoaded({ skip: body.action === 'skip' }), new Promise((r) => setTimeout(r, 50))]);
          return json(res, 202, state());
        case '/api/guess':
          await guesser.take(String(body.id), typeof body.text === 'string' ? body.text : undefined);
          return json(res, 200, state());
        case '/api/guess/show':
          await guesser.point(typeof body.id === 'string' ? body.id : undefined);
          return json(res, 200, {});
        case '/api/guess/on':
          guesser.setOn(body.on === true);
          broadcast();
          return json(res, 200, state());
        case '/api/modules':
          refreshRecordings();
          forget();
          guesser.refresh();
          return json(res, 200, state());
        case '/api/module':
          if (!opts.frameworkRoot) throw new Error('Framework mode is not enabled.');
          moduleDirectory(opts.frameworkRoot, String(body.module));
          selectedModule = String(body.module);
          refreshRecordings();
          codeEdits.clear();
          savedFile = null;
          guesser.refresh();
          broadcast();
          return json(res, 200, state());
        case '/api/run': {
          // one saved test, a module or everything from the Tests window; otherwise the test in the panel
          const other: RunSelection | null = typeof body.file === 'string' ? { file: body.file } : typeof body.module === 'string' ? { module: body.module } : body.all === true ? {} : null;
          if (!opts.frameworkRoot || (!other && !savedFile)) throw new Error('Save a test before running it.');
          if (run.running) throw new Error('A test run is already active.');
          const selection: RunSelection = other ?? { file: savedFile! };
          const own = !!selection.file && !!savedFile && path.resolve(opts.frameworkRoot, selection.file) === path.resolve(savedFile);
          run = { running: true, code: null, output: '', ...(own ? {} : { group: String(body.label ?? 'Saved tests').slice(0, 120) }) };
          const append = (s: string) => { run.output = (run.output + s).slice(-40000); broadcast(); };
          const saved = own && savedLabels?.file === savedFile ? savedLabels : null;
          const secrets = knownSecrets();
          const elements = new Map(session.steps.map((s) => [s.id, s.target?.code.replace(/^page\./, '')]));
          void runTests(opts.frameworkRoot, { ...selection, video: body.video === true }, append, secrets, secretsForRun().env).then(result => {
            run.code = result.code;
            const same = saved && savedLabels?.file === saved.file; // no other test was opened meanwhile
            run.why = result.why?.map((w) => {
              // a comment changed by hand matches no step, and then nothing is claimed
              const group = same ? saved.labels.find((l) => redact(l.label, [...secretValues(), ...secrets]) === w.step)?.ids : undefined;
              if (!group) return w;
              // one comment can stand for several steps: the error names the element
              const named = group.filter((id) => { const code = elements.get(id); return code && w.error.includes(code); });
              return { ...w, stepIds: named.length === 1 ? named : group };
            });
            run.output = result.output.slice(-40000) + (result.runId ? `\nRun saved: ${result.runId}\nView runs: vortex-qa history` : '');
          }).catch(e => { run.code = 1; run.output = e.message; }).finally(() => { run.running = false; broadcast(); });
          broadcast();
          return json(res, 202, state());
        }
        case '/api/mode':
          await session.setMode(String(body.mode) as Mode);
          return json(res, 200, state());
        case '/api/undo':
          session.undo();
          return json(res, 200, state());
        case '/api/clear':
          session.clear();
          return json(res, 200, state());
        case '/api/click-style':
          session.defaultClickStyle = (String(body.style) as typeof session.defaultClickStyle) || 'locator';
          broadcast();
          return json(res, 200, state());
        case '/api/options': {
          if (typeof body.flowName === 'string' && body.flowName.trim()) {
            if (gen.flowName !== body.flowName.trim()) codeEdits.clear();
            gen.flowName = body.flowName.trim();
            api.userNamed = true;
          }
          if (body.style === 'pom' || body.style === 'flat') { if (gen.style !== body.style) codeEdits.clear(); gen.style = body.style; }
          if (typeof body.coordsAsRatio === 'boolean') gen.coordsAsRatio = body.coordsAsRatio;
          broadcast();
          return json(res, 200, state());
        }
        case '/api/save':
          await session.flushPending();
          return json(res, 200, { entries: save({ replaceEdited: body.replaceEdited === true }), state: state() });
        case '/api/debug':
          return json(res, 200, { files: await session.debugSnapshot(debugDirectory) });
        default:
          return json(res, 404, { error: 'not found' });
      }
    } catch (e) {
      if (e instanceof EditedFilesError) return json(res, 409, { error: e.message, editedFiles: e.files });
      json(res, e instanceof AiError ? e.status : 500, { error: e instanceof Error ? e.message : String(e), ai: ai.status() });
    }
  });

  await new Promise<void>((resolve, reject) => {
    server.once('error', (e: NodeJS.ErrnoException) => {
      if (e.code === 'EADDRINUSE') reject(new PortInUseError(`Port ${opts.port} is already in use. Start with another port, for example: --panel-port ${opts.port + 1}`));
      else reject(e);
    });
    server.listen(opts.port, '127.0.0.1', () => resolve());
  });
  port = (server.address() as AddressInfo).port;
  const keepAlive = setInterval(() => {
    for (const c of clients) c.write(': ping\n\n');
  }, 15000);

  Object.assign(api, {
    url: `http://127.0.0.1:${port}/`,
    port,
    save,
    open,
    files,
    state,
    close: () =>
      new Promise<void>((resolve) => {
        clearInterval(keepAlive);
        locatorSearch?.abort();
        guesser.close();
        for (const c of clients) c.end();
        server.closeAllConnections?.();
        server.close(() => resolve());
      }),
  });
  return api;
}
