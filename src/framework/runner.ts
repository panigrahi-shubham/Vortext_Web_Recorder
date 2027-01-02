import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { EMPTY_SUITE, moduleDirectory } from './modules';
import { beginRun, finishRun, runDirectory } from './history';
import { secretValues, whyFailed, type Why } from './why';

export interface RunSelection { module?: string; file?: string; title?: string; list?: boolean; headed?: boolean; video?: boolean }
export interface RunResult { code: number; output: string; runId?: string; why?: Why[] }

export function selectionArgs(root: string, selection: RunSelection): string[] {
  if (selection.module && selection.file) throw new Error('Choose --module or --file, not both.');
  const args: string[] = [];
  let selected: string | undefined;
  if (selection.module) selected = moduleDirectory(root, selection.module);
  if (selection.file) {
    selected = path.resolve(root, selection.file);
    const tests = fs.realpathSync(path.join(root, 'tests'));
    if (!fs.existsSync(selected) || !fs.statSync(selected).isFile() || !selected.endsWith('.spec.ts')) throw new Error('Select an existing .spec.ts file inside tests/.');
    const rel = path.relative(tests, fs.realpathSync(selected));
    if (rel.startsWith('..') || path.isAbsolute(rel)) throw new Error('Test must stay inside tests/.');
  }
  if (selected) {
    // Playwright file filters are regexes, not literal paths.
    const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    args.push(escape(selected) + (selection.file ? '$' : escape(path.sep)));
  }
  if (selection.title) args.push('--grep', selection.title.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  return args;
}

function configuration(root: string): { file: string; supportsVideo: boolean } {
  const file = ['ts', 'js', 'mjs', 'cjs'].map(ext => path.join(root, `playwright.config.${ext}`)).find(file => fs.existsSync(file));
  if (!file) throw new Error('No Playwright configuration found. Run vortex-qa init in your project first.');
  return { file, supportsVideo: fs.readFileSync(file, 'utf8').includes('VORTEX_VIDEO') };
}

function child(root: string, args: string[], output?: (text: string) => void, env: NodeJS.ProcessEnv = {}, config = configuration(root).file): Promise<RunResult> {
  return new Promise(resolve => {
    let combined = '';
    const proc = spawn(process.execPath, [require.resolve('@playwright/test/cli'), 'test', '-c', config, ...args], {
      cwd: root, env: { ...process.env, FORCE_COLOR: '0', VORTEX_REPORT_DIR: '', ...env }, shell: false,
    });
    const append = (chunk: Buffer) => { const s = chunk.toString(); combined += s; output?.(s); };
    proc.stdout.on('data', append); proc.stderr.on('data', append);
    const interrupt = () => { proc.kill(); };
    process.once('SIGINT', interrupt); process.once('SIGTERM', interrupt);
    const cleanup = () => { process.removeListener('SIGINT', interrupt); process.removeListener('SIGTERM', interrupt); };
    proc.on('error', e => { cleanup(); resolve({ code: 1, output: combined + e.message }); });
    proc.on('close', (code, signal) => { cleanup(); resolve({ code: code ?? (signal ? 130 : 1), output: combined }); });
  });
}

/**
 * List the selected tests. The JSON report goes to its own file, because the project's config may
 * print to the console (dotenv, warnings, console.log) and that output must not end up in the JSON.
 */
async function discover(root: string, args: string[], config?: string): Promise<RunResult & { report: any }> {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'vortex-list-'));
  const file = path.join(directory, 'tests.json');
  try {
    const result = await child(root, [...args, '--list', '--reporter=json'], undefined, { PLAYWRIGHT_JSON_OUTPUT_FILE: file }, config);
    const text = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
    let report: any = null;
    try { report = JSON.parse(text); } catch { /* Playwright failed before reporting: show its console output */ }
    return { code: result.code, output: report ? text : result.output, report };
  } finally { fs.rmSync(directory, { recursive: true, force: true }); }
}

function isRunning(pid: number): boolean {
  try { process.kill(pid, 0); return true; }
  catch (e) { return (e as NodeJS.ErrnoException).code === 'EPERM'; }
}

/** A lock is stale when its process is gone, or when the computer restarted since (process ids are reused). */
function isStaleLock(content: string, modifiedAt: number): boolean {
  if (modifiedAt < Date.now() - os.uptime() * 1000 - 5000) return true;
  const pid = Number.parseInt(content, 10);
  // no id: the owner may be writing it right now, or it crashed before it could
  return pid > 0 ? !isRunning(pid) : Date.now() - modifiedAt > 10000;
}

function acquireLock(lockFile: string): number {
  for (let attempt = 0; ; attempt++) {
    try {
      const fd = fs.openSync(lockFile, 'wx');
      fs.writeFileSync(fd, String(process.pid));
      return fd;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e;
    }
    let owner = '';
    try {
      owner = fs.readFileSync(lockFile, 'utf8');
      if (attempt < 3 && isStaleLock(owner, fs.statSync(lockFile).mtimeMs)) {
        // Move it aside first, so that two runs starting together cannot both remove "the" stale lock.
        const aside = `${lockFile}.${process.pid}`;
        fs.renameSync(lockFile, aside);
        if (fs.readFileSync(aside, 'utf8') === owner) { fs.unlinkSync(aside); continue; }
        fs.renameSync(aside, lockFile); // another run had just taken it
      }
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'ENOENT' && attempt < 3) continue; // released meanwhile
    }
    throw new Error(`Another framework run is active${owner ? ` (process ${owner.trim()})` : ''}. Wait for it to finish or stop it.`);
  }
}

/** Explain the failed tests and keep the explanation with the run. Never lets a finished run fail. */
function explainRun(root: string, id: string, output: string, secrets: string[]): Why[] {
  try {
    const directory = runDirectory(root, id);
    const why = whyFailed(root, directory, output, [...secretValues(), ...secrets]);
    if (why.length) fs.writeFileSync(path.join(directory, 'why.json'), JSON.stringify(why, null, 2) + '\n');
    why.forEach((w, i) => fs.writeFileSync(path.join(directory, `bug-report-${i + 1}.txt`), w.report));
    return why;
  } catch { return []; }
}

/** A run that is not one of the user's own, such as a verification: its report goes to `directory` and not into the history. */
export interface PrivateRun { directory: string; config?: string }

/** Serialize framework runs across terminals and panel requests. `secrets` never appear in explanations. `env` is for this run only. */
export async function runTests(root: string, selection: RunSelection, output?: (text: string) => void, secrets: string[] = [], env: NodeJS.ProcessEnv = {}, apart?: PrivateRun): Promise<RunResult> {
  const args = selectionArgs(root, selection);
  if (selection.video && !configuration(root).supportsVideo) throw new Error('Your playwright.config was made by an older version and cannot record videos. Copy the two "video" lines and the timeout line from the playwright.config.ts of this version.');
  const lockFile = path.join(root, '.framework-run.lock');
  const fd = acquireLock(lockFile);
  try {
    const { report, ...discovered } = await discover(root, args, apart?.config);
    if (!report) return { code: discovered.code || 1, output: discovered.output || 'Could not read Playwright discovery results.' };
    let count = 0;
    const walk = (suites: any[]) => suites.forEach(s => { count += (s.specs ?? []).reduce((n: number, spec: any) => n + (spec.tests?.length ?? 0), 0); walk(s.suites ?? []); });
    walk(report.suites ?? []);
    if (!count) {
      const errors = report.errors ?? [];
      const otherErrors = errors.filter((e: { message?: string }) => !e.message?.includes('No tests found'));
      return { code: discovered.code || 2, output: otherErrors.length ? discovered.output : EMPTY_SUITE };
    }
    if (discovered.code) return discovered;
    if (selection.list) return { code: 0, output: discovered.output };
    if (apart) {
      const result = await child(root, args, output, { ...env, VORTEX_VIDEO: '', VORTEX_REPORT_DIR: apart.directory }, apart.config);
      const why = result.code && result.code !== 130 ? whyFailed(root, apart.directory, result.output, [...secretValues(), ...secrets]) : [];
      return { ...result, ...(why.length ? { why } : {}) };
    }
    const record = beginRun(root, selection);
    let result: RunResult;
    try {
      result = await child(root, [...args, ...(selection.headed ? ['--headed'] : [])], output, { ...env, VORTEX_VIDEO: selection.video ? '1' : '', VORTEX_REPORT_DIR: runDirectory(root, record.id) });
    } catch (error) {
      finishRun(root, record, 1, error instanceof Error ? error.message : String(error));
      throw error;
    }
    const why = result.code && result.code !== 130 ? explainRun(root, record.id, result.output, secrets) : [];
    finishRun(root, record, result.code, result.output);
    return { ...result, runId: record.id, ...(why.length ? { why } : {}) };
  } finally { fs.closeSync(fd); fs.unlinkSync(lockFile); }
}
