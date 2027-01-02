// The agent side of Vortex: what a connected AI may do with a website, and how. The AI decides; this file looks, acts
// one step at a time, records what the person does, writes and runs tests, and keeps the safety rules. It calls no AI.
import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { chromium, selectors, type Browser } from 'playwright';
import { describeStep } from '../codegen/model';
import { slug } from '../codegen/naming';
import { stripSecrets } from '../commands/recording';
import { discoverModules, moduleDirectory } from '../framework/modules';
import { EditedFilesError, listRecordings, openRecording, saveRecording, updateRecording } from '../framework/saving';
import { describeChain, renderChain } from '../locators/render';
import { RecorderSession } from '../recorder/session';
import { PortInUseError, startPanel, type Panel } from '../server/panel';
import type { GenerateOptions, Step } from '../types';
import { resolveTestIdAttr } from '../util/config';
import { readTextFile } from '../util/files';
import { ACTIONS, chosen, planAction, type Plan } from './actions';
import { Approvals } from './approvals';
import { readPage } from './collect';
import { compare, itemsOf, type SavedScreen } from './compare';
import { CONDITIONS, type Condition } from './conditions';
import { AgentError, bad } from './errors';
import { flagsOf, jumps, strip, watch, type Flag } from './frames';
import { checkPage, outline, type Expected } from './layout';
import { clear, open as openLocators, waysTo } from './locators';
import { look, refOf, toPicture, type Look } from './look';
import { createMemory, plainId, screenName, screenSeen, siteOf, TOPICS, writeWhole, type Bug, type Rule, type Topic } from './memory';
import { decodePng, encodePng, resize, type Image } from './png';
import { hasMask, mask, maskId, maskUrl, neverShow } from './privacy';
import { riskOfText, riskySteps, type Risk } from './risk';
import { runSaved, secretsFrom, secretsOf, sweep, verification, waitFor } from './runs';
import { checkFrom, stepsFrom, weakSteps, type SeenIds } from './steps';
import { suggest, testsOf } from './suggest';
import { openTab, SIZES, type SizeName, type Tab } from './tab';
import { RUNS, sourceOf, verify, type Outcome, type VerifyResult } from './verify';
import { createWindow } from './window';

type Body = Record<string, unknown>;
export interface AgentOptions {
  root: string;
  headless?: boolean;
  storageState?: string;
  url?: string;
  testIdAttr?: string;
  /** Name of the connected AI client, for the person. */
  client?: () => string;
  log?: (m: string) => void;
  /** How long a question waits before the AI is told to ask the person in the chat. */
  askMs?: number;
}
interface StoredRecording { id: string; name: string; site: string; createdAt: string; by: 'person' | 'ai'; size: { width: number; height: number }; storageState: boolean; steps: Step[] }
interface Job { test: string; kind: 'run' | 'verify'; phase: string; result: Body | null; error: string | null; done: Promise<void> }
interface Lock { tab: Tab; site: string; start: string; size: SizeName; hosts: Set<string>; last: Look | null; /** When the last action began, and when Vortex had finished looking after it. */ acted: number; since: number; seen: SeenIds; busy: boolean }

const WATCH_MS = 6000, LOADING_MS = 12_000, MAX_WAIT_S = 45;
const text = (v: unknown, name: string, max: number): string => { if (typeof v !== 'string' || !v.trim() || v.length > max) throw bad(`${name} must be a text of 1 to ${max} characters.`); return v.trim(); };
const optional = (v: unknown, name: string, max: number): string | null => (v === undefined || v === null || v === '' ? null : text(v, name, max));
const sha = (s: string, n = 6) => createHash('sha1').update(s).digest('hex').slice(0, n);

export function createAgent(o: AgentOptions) {
  const root = path.resolve(o.root), log = o.log ?? (() => {}), memory = createMemory(path.join(root, 'tests')), testIdAttr = o.testIdAttr ?? process.env.TEST_ID_ATTRIBUTE ?? resolveTestIdAttr(root), work = path.join(root, '.tmp', 'agent');
  const client = () => o.client?.() ?? 'An AI';
  const approvals = new Approvals(Date.now, () => void view.draw());
  const jobs = new Map<string, Job>(), diary: { at: string; what: string }[] = [];
  /** Passwords that the person typed while recording. They stay in this process and go only to the tests. */
  const typed: Record<string, string> = {};
  let browser: Browser | null = null, launching: Promise<Browser> | null = null, lock: Lock | null = null, doing = 'Waiting for the AI.', latest: string | null = null, closing = false;
  let recording: { id: string; name: string; session: RecorderSession; panel: Panel; stopped: Promise<void>; stop: () => void } | null = null, starting = false;
  sweep(root);
  if (testIdAttr !== 'data-testid') selectors.setTestIdAttribute(testIdAttr);

  const view = createWindow({
    state: () => ({ client: client(), site: lock && maskUrl(lock.start), doing, conditions: lock?.tab.conditions.active().map((c) => c.replace('_', ' ')) ?? [], approvals: approvals.waiting(), recording: recording && { name: recording.name, steps: recording.session.steps.length }, log: diary.slice(-60) }),
    decide: (id, allow) => { const a = approvals.waiting().find((x) => x.id === id); if (a && approvals.decide(id, allow)) wrote(`You ${allow ? 'allowed' : 'refused'}: ${a.what}`); },
    done: () => recording?.stop(),
    normal: () => void lock?.tab.conditions.restore().then(() => view.draw()),
  });
  const now = (what: string) => { doing = what; void view.draw(); };
  const wrote = (what: string) => { diary.push({ at: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' }), what }); if (diary.length > 200) diary.shift(); void view.draw(); };

  async function chrome(): Promise<Browser> {
    if (browser?.isConnected()) return browser;
    launching ??= chromium.launch({ headless: o.headless ?? false, handleSIGINT: false, handleSIGTERM: false, handleSIGHUP: false })
      .catch((e) => { throw new AgentError('NO_BROWSER', /Executable doesn't exist/.test((e as Error).message) ? 'The test browser is not installed. Ask the person to run "npx playwright install chromium".' : `The browser did not start: ${(e as Error).message.split('\n')[0]}`); })
      .finally(() => { launching = null; });
    const b = browser = await launching;
    b.once('disconnected', () => { if (browser === b) { browser = null; lock = null; approvals.drop(); } });
    return b;
  }

  // ---- one website at a time
  const locked = (): Lock => { if (!lock) throw new AgentError('NOT_LOCKED', 'Call lock_device first.'); return lock; };
  function free(): Lock {
    const l = locked();
    if (recording || starting) throw new AgentError('RECORDING', 'The person is recording now. Wait until they have finished, then call stop_recording.');
    return l;
  }
  /** One action at a time, so that two calls of the AI cannot mix. */
  async function alone<T>(label: string, job: (l: Lock) => Promise<T>, away = false): Promise<T> {
    const l = free();
    if (l.busy) throw new AgentError('BUSY', 'Another call is still working on this page. Wait for its answer.');
    if (!away && l.tab.conditions.away()) throw new AgentError('AWAY', `The page is away (${l.tab.conditions.active().join(', ')}). Call set_condition with "normal" first.`);
    l.busy = true;
    now(label);
    try { return await job(l); } finally { l.busy = false; now('Waiting for the AI.'); }
  }
  const hostOf = (url: string): string | null => { try { const u = new URL(url); return /^https?:$/.test(u.protocol) ? u.host : null; } catch { return null; } };
  const mayOpen = (hosts: Set<string>) => (url: string) => { const h = hostOf(url); return !!h && hosts.has(h); };

  function listDevices(): Body {
    return { devices: Object.entries(SIZES).map(([device, s]) => ({ device, window: `${s.width}x${s.height}`, what: s.what, locked: lock?.size === device })), website: lock && maskUrl(lock.start), note: 'These are window sizes of Chromium on this computer, not real phones. For a real Android phone, use Vortex for Android.' };
  }

  async function lockDevice(body: Body): Promise<Body> {
    const raw = optional(body.url, 'url', 2000) ?? o.url, device = String(body.device ?? 'desktop') as SizeName;
    if (!raw) throw bad('Give url: the address of the website under test.');
    if (!hostOf(raw)) throw bad('url must be a full address that begins with http:// or https://.');
    if (!Object.hasOwn(SIZES, device)) throw bad(`device must be one of: ${Object.keys(SIZES).join(', ')}.`);
    if (recording || starting) throw new AgentError('RECORDING', 'The person is recording now.');
    const also = Array.isArray(body.also_allowed) ? body.also_allowed.map((x) => { const s = text(x, 'also_allowed', 300); return hostOf(s) ?? hostOf(`https://${s}`) ?? (() => { throw bad('also_allowed must hold names of websites, such as login.example.com.'); })(); }) : [];
    if (lock) await releaseDevice();
    const b = await chrome(), hosts = new Set([hostOf(raw)!, ...also]);
    let state: { cookies: never[]; origins: never[] } | undefined;
    if (o.storageState) try { state = JSON.parse(readTextFile(path.resolve(root, o.storageState))); } catch { throw new AgentError('NO_SIGN_IN', `The saved sign-in ${o.storageState} cannot be read. Ask the person to save it again with --save-state.`); }
    await view.open(b);
    const tab = await openTab(b, { size: device, testIdAttr, storageState: state, mayOpen: mayOpen(hosts) });
    lock = { tab, site: siteOf(raw), start: raw, size: device, hosts, last: null, acted: Date.now(), since: Date.now(), seen: new Map(), busy: false };
    wrote(`Opened ${maskUrl(raw)} (${device})`);
    try {
      return await alone('Opening the website', async (l) => {
        const t0 = Date.now();
        await tab.page().goto(raw, { waitUntil: 'commit', timeout: 30_000 }).catch((e) => { throw new AgentError('NOT_OPENED', `The website could not be opened: ${mask((e as Error).message.split('\n')[0]).slice(0, 200)}. Check that it is running.`); });
        const first = tab.page().url();
        if (!mayOpen(l.hosts)(first)) { const h = hostOf(first); if (h) { l.hosts.add(h); } } // "example.com" sends everybody to "www.example.com"
        const w = await watch(source(l), { maxMs: WATCH_MS, loadingMs: LOADING_MS });
        l.since = Date.now();
        return { locked: true, device, ...(state ? { signed_in: 'with the sign-in that the person saved' } : {}), allowed_websites: [...l.hosts], ...story(w, t0, false, false), ...shown(await take(l, body.picture !== false), body.picture !== false) };
      });
    } catch (e) { await releaseDevice(); throw e; }
  }

  async function releaseDevice(): Promise<Body> {
    const l = lock;
    if (!l) return { released: false, note: 'Nothing was locked.' };
    lock = null;
    approvals.drop();
    await Promise.race([l.tab.conditions.restore(), new Promise((r) => setTimeout(r, 3000))]).catch(() => {});
    await l.tab.close();
    wrote('Closed the website');
    return { released: true };
  }

  // ---- looking
  const source = (l: Lock) => ({ screenshot: () => l.tab.page().screenshot({ scale: 'css', timeout: 4000 }), read: async () => (mayOpen(l.hosts)(l.tab.page().url()) ? readPage(l.tab.page(), mayOpen(l.hosts)) : null), pending: () => l.tab.pending() });
  const isErrorPage = (url: string) => url.startsWith('chrome-error:');
  function otherSite(l: Lock): void {
    const url = l.tab.page().url();
    if (mayOpen(l.hosts)(url) || url === 'about:blank') return;
    l.last = null;
    if (isErrorPage(url)) throw new AgentError('NO_PAGE', `The browser could not load the page and shows its own error page${l.tab.conditions.active().includes('offline') ? ', because it is offline. That is what a person sees then' : ''}. Use do_action "reload", or "open_page".`);
    throw new AgentError('OTHER_SITE', `The browser shows another website now (${hostOf(url) ?? url.split(':')[0]}). Vortex does not show it. Use do_action "back", or lock_device with this website in also_allowed when it belongs to the test.`);
  }
  async function take(l: Lock, picture: boolean): Promise<Look> {
    otherSite(l);
    const seen = await look(l.tab.page(), { mayRead: mayOpen(l.hosts), picture });
    l.last = seen;
    for (const n of seen.read.nodes) if (n.testId) l.seen.set(n.testId, [n.name, n.text].filter(Boolean).join(' ').slice(0, 200));
    try { memory.sawScreen(l.site, screenSeen(seen.read, seen.masked, l.tab.conditions.active())); } catch (e) { log(`screen_map was not written: ${(e as Error).message}`); }
    return seen;
  }
  function shown(l: Look, picture: boolean): Body {
    const { scroll, size } = l.read, more = scroll.height - size.height - scroll.y;
    return {
      screen_id: l.id, screen_name: screenName(l.read.url), url: l.url, title: l.title, window: `${size.width}x${size.height}`, ...(scroll.height > size.height + 2 ? { scrolled: `${scroll.y} of ${scroll.height - size.height} pixels${more > 2 ? '; there is more below' : ''}` } : {}),
      elements: l.elements, ...(l.moreElements ? { more_elements: l.moreElements } : {}), ...(l.hidden ? { hidden_private_values: l.hidden } : {}), ...(l.read.foreign.length ? { other_websites_inside: `${l.read.foreign.length} part(s) of the page belong to other websites. They are not shown.` } : {}),
      ...(lock?.tab.conditions.active().length ? { active_conditions: lock.tab.conditions.active() } : {}), ...(picture ? { picture: l.picture } : {}), ...(picture && !l.picture ? { picture_note: 'The page kept moving, so Vortex could not tell what is private in a picture.' } : {}),
    };
  }
  const flagged = (f: Flag[]) => f.map((x) => ({ ...x, what: mask(x.what) }));
  function story(w: Awaited<ReturnType<typeof watch>>, t0: number, moves: boolean, asked: boolean): Body {
    const flags = flagged(flagsOf(w, t0, moves)), pics = asked || flags.length ? strip(w) : null;
    return {
      screen_problems: flags, stands_still: w.stable, still_after_ms: w.stable ? w.stableAt : null, watched_ms: w.tookMs, ...(w.every ? { measured_every_ms: w.every } : {}),
      ...(pics ? { way: { picture: toPicture(pics.img), at_ms: pics.times, ...(pics.blurred ? { blurred: `${pics.blurred} of ${pics.times.length} pictures are blurred: the page was changing, so Vortex could not know what is private in them.` } : {}) } } : {}),
    };
  }
  /** What the browser said since the last call: new tabs, boxes, files. */
  function happened(l: Lock): Body {
    const boxes = l.tab.popups.splice(0), news = l.tab.news.splice(0);
    return {
      ...(boxes.length ? { browser_boxes: boxes.map((b) => ({ type: b.type, message: mask(b.message), answered: b.answered })) } : {}), ...(news.length ? { browser_news: news } : {}),
      ...(boxes.some((b) => b.answered === 'dismiss') ? { box_note: 'Vortex answered a question of the browser with Cancel. To accept it, do the same action again with dialog: { "answer": "accept", "text": the exact message }.' } : {}),
    };
  }
  /** Something that came late, after the last answer. */
  const late = (l: Lock, seen: Look): Flag[] => flagged(jumps(seen.read.shifts, l.since, seen.read.size.height)).map((f) => ({ ...f, what: f.what.replace(' after it was already shown', ' after the page already stood still') }));

  const getScreen = (body: Body) => alone('Looking at the page', async (l) => {
    const t0 = Date.now(), w = await watch(source(l), { maxMs: 3000, loadingMs: 6000, quietMs: 250 }), seen = await take(l, body.picture !== false);
    const problems = [...flagged(flagsOf({ ...w, shifts: [] }, t0)), ...flagged(jumps(w.shifts, l.since, seen.read.size.height)), ...late(l, seen)];
    return { ...(problems.length ? { screen_problems: problems } : {}), ...happened(l), ...shown(seen, body.picture !== false) };
  });

  // ---- acting
  interface Expect { text?: string; gone?: string; picture_changes?: true }
  function expectFrom(body: Body): Expect | null {
    if (body.expect === undefined) return null;
    const e = (body.expect ?? {}) as Body, t = optional(e.text, 'expect.text', 300), gone = optional(e.gone, 'expect.gone', 300);
    if (!t && !gone && e.picture_changes !== true) throw bad('expect needs text (must appear), gone (must disappear) or picture_changes: true.');
    return { ...(t ? { text: t } : {}), ...(gone ? { gone } : {}), ...(e.picture_changes === true ? { picture_changes: true as const } : {}) };
  }
  function isMet(e: Expect, a: Look, b: Look): boolean {
    const has = (words: string) => b.texts.some((x) => x.includes(words));
    const moved = () => { if (!a.grey || !b.grey || a.grey.width !== b.grey.width || a.grey.height !== b.grey.height) return true; let n = 0; for (let i = 0; i < a.grey.data.length; i += 3) if (Math.abs(a.grey.data[i] - b.grey.data[i]) > 24) n++; return n > 60; };
    return (!e.text || has(e.text)) && (!e.gone || !has(e.gone)) && (!e.picture_changes || moved());
  }

  async function act(body: Body): Promise<Body> {
    const pictures = ['none', 'after', 'way'].includes(String(body.pictures)) ? String(body.pictures) : 'both', longest = body.wait_seconds === undefined ? null : Math.min(20_000, Math.max(1000, 1000 * (Number(body.wait_seconds) || 0)));
    const expect = expectFrom(body), box = (body.dialog ?? null) as { answer?: string; text?: string; prompt?: string } | null;
    if (!ACTIONS.includes(body.action as 'click')) throw bad(`action must be one of: ${ACTIONS.join(', ')}.`);
    if (box && (box.answer !== 'accept' && box.answer !== 'dismiss' || box.answer === 'accept' && !box.text)) throw bad('dialog needs answer (accept or dismiss) and, to accept, text: the exact message of the box.');
    let approval = typeof body.approval_id === 'string' ? body.approval_id : null;
    for (let turn = 0; ; turn++) {
      const result = await alone('Doing one action', async (l): Promise<Body & { ask?: Plan & { risk: Risk } }> => {
        const { tab } = l, leaving = ['back', 'reload', 'open_page'].includes(String(body.action)), away = !mayOpen(l.hosts)(tab.page().url());
        if (away && !leaving) otherSite(l);
        const last = l.last, before = away ? null : await look(tab.page(), { mayRead: mayOpen(l.hosts), picture: pictures === 'both' || body.x !== undefined || !!expect?.picture_changes });
        const problems = before ? late(l, before) : [];
        const p = before ? await planAction(body, { page: tab.page(), last, now: before, mayOpen: mayOpen(l.hosts), secret }) : leaving ? await planAction(body, { page: tab.page(), base: l.start, last: null, now: EMPTY, mayOpen: mayOpen(l.hosts), secret }) : null;
        const boxRisk = box?.answer === 'accept' ? riskOfText(box.text!) : null, risk = p!.risk ?? boxRisk, key = `${l.site}|${p!.key}|${box?.answer ?? ''}|${box?.text ?? ''}`;
        if (risk && !(approval && approvals.use(approval, key))) return { ask: { ...p!, what: box?.answer === 'accept' ? `${p!.what}, and answer "${mask(box.text!)}" with OK` : p!.what, key, risk } };
        tab.popups.length = tab.news.length = 0;
        tab.answerWith({ action: box?.answer === 'accept' ? 'accept' : 'dismiss', text: box?.text ?? null, prompt: box?.prompt });
        const t0 = l.acted = Date.now();
        now(p!.what);
        await p!.run();
        const actionMs = Date.now() - t0;
        wrote(p!.what);
        const done: Body = { action_done: true, action: p!.what, ...(risk ? { approved_by_person: true } : {}), action_ms: actionMs, ...(p!.found?.fallback ? { fallback_used: p!.found.fallback.map((x) => ({ wanted: mask(x.wanted), why: x.why, used: mask(x.used) })), fallback_note: 'The first locator did not find the element. Vortex used a fallback. Tell the person, and correct the first locator.' } : {}) };
        let after: Look, w: Awaited<ReturnType<typeof watch>>;
        try {
          await tab.page().waitForLoadState('domcontentloaded', { timeout: 10_000 }).catch(() => {});
          w = await watch(source(l), { maxMs: longest ?? WATCH_MS, loadingMs: longest ?? LOADING_MS });
          after = await take(l, pictures !== 'none');
          // The expected result can come a little later than the still page.
          for (const until = t0 + actionMs + (longest ?? WATCH_MS); expect && before && !isMet(expect, before, after) && Date.now() < until;) { await new Promise((r) => setTimeout(r, 250)); after = await take(l, pictures !== 'none'); }
        } catch (e) {
          l.last = null;
          return { ...done, ...(problems.length ? { screen_problems: problems } : {}), ...happened(l), warning: `The action was done, but the page could not be read after it. ${e instanceof AgentError ? e.message : mask((e as Error).message.split('\n')[0]).slice(0, 200)} Do not repeat the action.` };
        } finally { tab.answerWith({ action: 'dismiss', text: null }); }
        const what = story(w, t0, !!p!.moves, pictures === 'way');
        (what.screen_problems as Flag[]).unshift(...problems);
        l.since = Date.now();
        const errors = tab.errors.filter((e) => e.at >= t0 && e.own).length, was = new Set(before?.texts), is = new Set(after.texts);
        return {
          ...done, ...(expect && before ? isMet(expect, before, after) ? { expected_seen: true } : { expected_seen: false, warning: 'What you expected did not happen. The click may have hit something else. Do not repeat it before you have looked.' } : {}), ...what, ...happened(l), ...(errors ? { new_errors: errors, errors_note: 'The website reported errors after this action. get_logs shows them.' } : {}),
          ...(before?.picture && pictures === 'both' ? { before: { picture: before.picture } } : {}), after: shown(after, pictures !== 'none'),
          appeared: after.texts.filter((t) => !was.has(t)).slice(0, 40), gone: [...was].filter((t) => !is.has(t)).slice(0, 40), nothing_changed: !!before && before.url === after.url && before.texts.join('\n') === after.texts.join('\n') && before.elements.join('\n') === after.elements.join('\n'),
        };
      });
      if (!result.ask) return result;
      const { what, key, risk } = result.ask, why = optional(body.why, 'why', 300);
      if (turn > 2) throw new AgentError('PAGE_CHANGED', 'The page keeps changing, so the approval does not fit any more. Nothing was done. Call get_screen again.');
      const a = approvals.ask({ kind: risk.kind, what, because: mask(risk.because), why: why && mask(why), key }), state = await answer(a.id);
      if (state === 'allowed') { approval = a.id; continue; }
      return refusal(a.id, state, what, risk);
    }
  }
  const EMPTY: Look = { id: '', url: '', title: '', read: { url: '', title: '', size: { width: 0, height: 0 }, scroll: { x: 0, y: 0, width: 0, height: 0 }, nodes: [], frames: [], foreign: [], more: 0, shifts: [] }, masked: [], safe: null, grey: null, picture: null, blank: false, elements: [], moreElements: 0, texts: [], hidden: 0 };
  const secret = (name: string): string | undefined => process.env[name] || typed[name] || secretsFrom(root)[name];

  async function answer(id: string) { now('Waiting for your answer.'); await view.show(await chrome()); const s = await approvals.wait(id, o.askMs ?? 40_000); now('Waiting for the AI.'); return s; }
  const refusal = (id: string, state: string, what: string, risk: Risk): Body => (state === 'waiting'
    ? { action_done: false, needs_approval: true, approval_id: id, action: what, reason: `${risk.kind}: ${mask(risk.because)}`, note: o.headless ? 'Vortex did nothing. It was started with --headless, so there is no window in which the person can allow this. Ask them to start it without --headless.' : 'Vortex did nothing yet. The person must allow this in the window "Vortex - connected AI". Tell them, then call the same tool again with the same input and this approval_id.' }
    : { action_done: false, refused_by_person: true, action: what, note: 'The person did not allow this. Do not try to reach the same result another way. Ask them how to go on.' });
  /** Asks for one thing that is not an action on the page. Null when it is allowed. */
  async function permission(body: Body, key: string, what: string, risk: Risk): Promise<Body | null> {
    if (approvals.use(body.approval_id, key)) return null;
    const a = approvals.ask({ kind: risk.kind, what, because: risk.because, why: null, key }), state = await answer(a.id);
    return state === 'allowed' && approvals.use(a.id, key) ? null : refusal(a.id, state === 'allowed' ? 'refused' : state, what, risk);
  }

  // ---- locators
  const getLocators = (body: Body) => alone('Looking for locators', async (l) => {
    const last = l.last, seen = await take(l, false), pick = await chosen(body, { page: l.tab.page(), last, now: seen });
    if (!pick) throw bad('Give element or locator.');
    const { list } = await waysTo(seen.read.frames[pick.node.frame], pick.node.tid), usable = openLocators(list), m = seen.masked[pick.node.id];
    const say = (c: (typeof usable)[number]) => ({ locator: clear(c.chain) ?? undefined, code: c.code, confidence: c.score, why: describeChain(c.chain), ...(c.warnings.length ? { warnings: c.warnings } : {}) });
    const ready = usable.filter((c) => clear(c.chain)), second = ready.find((c) => c.kind !== ready[0].kind);
    return {
      screen_id: seen.id, element: refOf(pick.node), name: m.name || m.text, locators: usable.slice(0, 8).map(say), best: ready[0] ? say(ready[0]) : null, fallback: second ? say(second) : null,
      ...(pick.found?.fallback ? { fallback_used: pick.found.fallback.map((x) => ({ wanted: mask(x.wanted), why: x.why, used: mask(x.used) })) } : {}),
      point: { x: Math.round(pick.node.rect.x + pick.node.rect.w / 2), y: Math.round(pick.node.rect.y + pick.node.rect.h / 2), confidence: 10, why: 'only when nothing else works: it breaks with every other window size' },
      ...(list.length > usable.length ? { left_out: `${list.length - usable.length} locators with private data` } : {}),
      note: 'The order is: test id, label, text, relative position, and a point last. Confidence is a rule of thumb from 0 to 100, not a measurement. Each locator finds exactly this element now.',
    };
  });

  // ---- judging a page
  const checkScreen = (body: Body) => alone('Checking the page', async (l) => {
    const expected = (Array.isArray(body.expected) ? body.expected : []).map((e: Body, i): Expected => { if (!e || !['test_id', 'name', 'text'].includes(String(e.by)) || typeof e.value !== 'string' || !e.value) throw bad(`expected[${i}] needs by (test_id, name or text) and value.`); return { by: e.by as Expected['by'], value: e.value }; });
    const seen = await take(l, true), name = (n: Look['read']['nodes'][number]) => { const m = seen.masked[n.id]; return (m.name || m.text || m.placeholder || maskId(n.testId) || n.tag).slice(0, 80); };
    const found = checkPage(seen.read, name, expected), pic = seen.safe && { ...seen.safe, data: Uint8Array.from(seen.safe.data) };
    if (pic) outline(pic, found.flatMap((p) => (p.box ? [p.box] : [])));
    return {
      screen_id: seen.id, screen_name: screenName(seen.read.url), problems: found.slice(0, 40).map((p) => ({ problem: p.kind, sure: p.sure, what: p.what, ...(p.nodes.length ? { elements: p.nodes.map(refOf) } : {}) })), problem_count: found.length, ...(pic && body.picture !== false ? { picture: toPicture(pic) } : {}), checked: ['overlap', 'cut_off', 'misaligned', 'covered', 'broken_image', ...(expected.length ? ['missing'] : [])],
      note: [expected.length ? '' : 'Give "expected" to find missing elements: Vortex cannot know what should be here.', seen.read.foreign.length ? 'Parts of other websites on this page were not checked.' : '', l.size === 'desktop' ? '' : 'This is a window on a computer, so no keyboard of a phone opens. What a keyboard would hide can only be checked on a real phone.', 'These are rules about places and sizes, not about right and wrong content. "maybe" needs a look at the picture.'].filter(Boolean).join(' '),
    };
  });

  const keptDir = (site: string) => path.join(work, 'screens', site), keptFile = (site: string, n: string) => path.join(keptDir(site), `${slug(n).slice(0, 40) || 'page'}-${sha(n)}`);
  const kept = (site: string): string[] => { try { return fs.readdirSync(keptDir(site)).filter((f) => f.endsWith('.json')).map((f) => (JSON.parse(fs.readFileSync(path.join(keptDir(site), f), 'utf8')) as SavedScreen).name); } catch { return []; } };
  const compareScreens = (body: Body) => alone('Comparing pages', async (l) => {
    const save = optional(body.save_as, 'save_as', 80), wanted = optional(body.with, 'with', 80), site = body.with_site === undefined ? l.site : siteOf(/^https?:/.test(String(body.with_site)) ? String(body.with_site) : `https://${String(body.with_site)}`);
    if (!save === !wanted) throw bad('Give either save_as (keep the page that is open now) or with (compare the open page with a kept one).');
    if (wanted && !fs.existsSync(`${keptFile(site, wanted)}.json`)) throw new AgentError('NO_SCREEN', `No page is kept under the name "${wanted}". ${kept(site).length ? `Kept: ${kept(site).join(', ')}.` : 'Open the first version and call this with save_as.'}`);
    const seen = await take(l, true);
    if (!seen.safe) throw new AgentError('NO_PICTURE', 'The page keeps moving, so Vortex could not take a safe picture of it.');
    const is: SavedScreen = { name: save ?? 'now', site: l.site, url: seen.url, at: new Date().toISOString(), window: `${seen.read.size.width}x${seen.read.size.height}`, items: itemsOf(seen.read, seen.masked) };
    if (save) {
      writeWhole(`${keptFile(l.site, save)}.json`, JSON.stringify(is)); writeWhole(`${keptFile(l.site, save)}.png`, encodePng(seen.safe));
      return { kept: save, items: is.items.length, note: 'Now open the other version of this page and call compare_screens with "with": the new build, another address (then give with_site), or another window size. Private data is hidden in what is kept.' };
    }
    const old = JSON.parse(fs.readFileSync(`${keptFile(site, wanted!)}.json`, 'utf8')) as SavedScreen, pic = decodePng(fs.readFileSync(`${keptFile(site, wanted!)}.png`)), r = compare({ screen: old, img: pic }, { screen: is, img: seen.safe });
    const label = (x: SavedScreen) => ({ name: x.name, url: x.url, window: x.window, taken: x.at.slice(0, 16).replace('T', ' ') });
    return { compared: [label(old), label(is)], differences: r.differences.slice(0, 80), difference_count: r.differences.length, same_items: r.same, side_by_side: { picture: toPicture(beside(pic, seen.safe)) }, ...(r.not_compared.length ? { not_compared: r.not_compared } : {}), note: `Left: "${old.name}". Right: now. A difference is not always a fault: the story, the business rules or the person say what is right.` };
  });
  function beside(a: Image, b: Image): Image {
    const fit = (i: Image) => (i.width > 760 ? resize(i, 760, Math.round(i.height * 760 / i.width)) : i), x = fit(a), y = fit(b), gap = 16, h = Math.max(x.height, y.height), w = x.width + gap + y.width, data = new Uint8Array(w * h * 4).fill(255);
    for (const [img, at] of [[x, 0], [y, x.width + gap]] as const) for (let r = 0; r < img.height; r++) data.set(img.data.subarray(r * img.width * 4, (r + 1) * img.width * 4), (r * w + at) * 4);
    return { width: w, height: h, data };
  }

  const setCondition = (body: Body) => alone('Changing the conditions', async (l) => {
    const name = String(body.condition), c = l.tab.conditions;
    if (name !== 'normal' && !CONDITIONS.includes(name as Condition)) throw bad(`condition must be normal, ${CONDITIONS.join(', ')}.`);
    const t0 = l.acted = Date.now();
    let effect: string;
    if (name === 'normal') {
      const r = await c.restore();
      effect = r.restored.length ? `Ended: ${r.restored.join(', ')}. The browser is as it was.` : 'There was nothing to end.';
      if (r.failed.length) return { condition: 'normal', still_active: c.active(), failed: r.failed.map((f) => `${f.condition}: ${f.why}`), note: 'release_device closes this browser window, and with it every condition.' };
    } else effect = await c.set(name as Condition);
    wrote(name === 'normal' ? 'Back to normal conditions' : `Condition: ${name.replace('_', ' ')}`);
    l.last = null;
    l.since = Date.now();
    const base = { condition: name, effect, active: c.active(), note: c.active().length ? 'Vortex ends all conditions when you call this with "normal", release the device or stop.' : null };
    if (c.away()) return base;
    if (isErrorPage(l.tab.page().url())) return { ...base, warning: 'The browser shows its own error page now. Use do_action "reload" or "open_page".' };
    const w = await watch(source(l), { maxMs: 4000, loadingMs: 8000 });
    return { ...base, ...story(w, t0, true, false), ...happened(l), after: shown(await take(l, body.picture !== false), body.picture !== false) };
  }, true);

  function getLogs(): Body {
    const l = locked(), all = l.tab.errors.filter((e) => e.at >= l.acted), seen = new Map<string, { kind: string; what: string; times: number }>();
    for (const e of all.filter((x) => x.own)) { const k = `${e.kind}|${e.what}`, s = seen.get(k); if (s) s.times++; else seen.set(k, { kind: e.kind, what: e.what, times: 1 }); }
    return { since: 'the last do_action, or lock_device when there was none', crashed: all.some((e) => e.what === 'The page crashed'), errors: [...seen.values()].slice(0, 40), errors_of_other_websites: all.filter((e) => !e.own).length, note: 'script: an error in the code of the page. console: an error that the page wrote. request: no answer. server: an answer with an error number.' };
  }

  // ---- recording by the person
  const recordingPath = (id: string) => { if (!/^(?:rec|ai)-[a-z0-9-]{6,40}$/.test(id)) throw new AgentError('NO_RECORDING', 'There is no such recording.'); return path.join(work, 'recordings', `${id}.json`); };
  const store = (r: StoredRecording) => { writeWhole(recordingPath(r.id), JSON.stringify({ ...r, steps: stripSecrets(r.steps) })); latest = r.id; };
  const load = (id: string): StoredRecording => { try { return JSON.parse(fs.readFileSync(recordingPath(id), 'utf8')) as StoredRecording; } catch (e) { if (e instanceof AgentError) throw e; throw new AgentError('NO_RECORDING', 'There is no such recording.'); } };

  async function startRecording(body: Body): Promise<Body> {
    const l = free();
    if (o.headless && !process.env.VORTEX_TEST_RECORDER) throw new AgentError('NO_WINDOW', 'Vortex was started with --headless, so the person cannot record. Ask them to start it without --headless.');
    const name = optional(body.name, 'name', 100) ?? 'recorded flow', id = `rec-${Date.now().toString(36)}-${randomUUID().slice(0, 6)}`, { width, height } = SIZES[l.size], viewport = { width, height }, url = optional(body.url, 'url', 2000) ?? l.start;
    if (!mayOpen(l.hosts)(url)) throw new AgentError('OTHER_SITE', 'This address belongs to another website than the one under test.');
    starting = true;
    now('Opening the recorder for you.');
    let session: RecorderSession | null = null;
    try {
      session = await RecorderSession.launch({ url, viewport, headless: o.headless ?? false, storageState: o.storageState && path.resolve(root, o.storageState), testIdAttr, allowCss: false, ui: true, log });
      const gen: GenerateOptions = { flowName: name, viewport, style: 'flat', keepSecrets: false, testIdAttr, ...(o.storageState ? { storageState: o.storageState } : {}) };
      const panelFor = (port: number) => startPanel(session!, { frameworkRoot: root, module: discoverModules(root)[0], port, outDir: path.join(root, 'tests'), overwrite: false, cwd: root, log, gen });
      const panel = await panelFor(o.headless ? 0 : 4800).catch((e) => { if (e instanceof PortInUseError) return panelFor(0); throw e; });
      await session.start();
      if (!o.headless) { const c = await session.browser.newContext({ viewport: null }), p = await c.newPage(); await p.goto(panel.url).catch(() => {}); }
      let stop!: () => void;
      const asked = new Promise<void>((r) => { stop = r; }), s = session;
      s.browser.once('disconnected', stop);
      s.on('update', () => { if (s.pages.length && s.pages.every((p) => p.isClosed())) stop(); void view.draw(); });
      const stopped = asked.then(async () => {
        now('Reading what you recorded.');
        await s.flushPending().catch(() => {});
        const steps = structuredClone(s.steps) as Step[];
        for (const x of secretsOf(steps, gen)) if (x.value) { typed[x.name] = x.value; neverShow(x.value); }
        await panel.close().catch(() => {}); await s.close().catch(() => {});
        store({ id, name, site: l.site, createdAt: new Date().toISOString(), by: 'person', size: viewport, storageState: !!o.storageState, steps });
        recording = null;
        wrote(`You recorded "${name}" (${steps.length} steps)`);
        now('Waiting for the AI.');
      });
      recording = { id, name, session: s, panel, stopped, stop };
      wrote(`The AI asked you to record: ${name}`);
    } catch (e) { await session?.close().catch(() => {}); throw e; } finally { starting = false; }
    await view.show(await chrome());
    return { recording_id: id, status: 'recording', note: 'Tell the person: a recorder browser has opened. Do the steps there, and press "I am done" in the window "Vortex - connected AI", or tell you. Then call stop_recording. Do not use the page until then.' };
  }
  async function stopRecording(): Promise<Body> {
    if (recording) { const { id, stopped, stop } = recording; stop(); await stopped; return recordingOf(id); }
    if (latest?.startsWith('rec-')) return recordingOf(latest);
    throw new AgentError('NOT_RECORDING', 'No recording is running.');
  }

  /** A step as short, clean JSON. */
  function cleanStep(s: Step, i: number): Body {
    const safe = (v: unknown) => (typeof v === 'string' ? mask(v) : v);
    const at = s.assertion?.target ?? s.target, second = withFallback(s).fallback?.chain;
    const element = at && (at.kind === 'coords' ? 'a point on the page, without a name' : clear(at.chain) ?? renderChain(at.chain));
    const hide = <T>(v: T): T => JSON.parse(JSON.stringify(v ?? null), (_k, x) => safe(x)) as T;
    return {
      step: i + 1, do: mask(describeStep(s)), action: s.kind, page: maskUrl(s.page.url), ...(s.page.tab ? { tab: s.page.tab + 1 } : {}), ...(element ? { element: hide(element), confidence: at!.score } : {}), ...(second && s.kind !== 'assert' ? { fallback: hide(clear(second) ?? renderChain(second)) } : {}),
      ...(s.kind === 'fill' ? { types: s.secret ? '[hidden]' : safe(s.value ?? '') } : s.values ? { chooses: s.values.map(safe) } : s.kind === 'press' ? { key: s.value } : {}),
      ...(s.assertion ? { check: { kind: s.assertion.type, ...(s.assertion.expected !== undefined ? { expected: safe(s.assertion.expected) } : {}), expected_from: s.comment?.startsWith('Expected value from ') ? mask(s.comment) : 'chosen by the person in the recorder' } } : {}),
      ...(s.suggestions.some((g) => g.accepted) ? { checks_after: s.suggestions.filter((g) => g.accepted).map((g) => ({ check: mask(g.label), kind: g.assertion.type, ...(g.assertion.expected !== undefined ? { expected: safe(g.assertion.expected) } : {}), expected_from: 'seen on the website while recording: unconfirmed' })) } : {}),
      ...(s.optional ? { only_if_shown: true } : {}), ...(s.dialog ? { browser_box: { message: mask(s.dialog.message), answer: s.dialog.action } } : {}), ...(s.popup ? { opens_new_tab: true } : {}), ...(s.download ? { downloads: mask(s.download.suggestedFilename) } : {}), ...(s.warnings.length ? { warnings: s.warnings.map(mask) } : {}),
    };
  }
  function clean(name: string, steps: Step[], extra: Body): Body {
    const risky = riskySteps(steps);
    return { ...extra, name: mask(name), steps: steps.map(cleanStep), ...(risky.length ? { steps_that_need_approval: risky.map((r) => ({ step: r.step, reason: `${r.risk.kind}: ${mask(r.risk.because)}` })) } : {}), note: 'Values marked "unconfirmed" are what the website showed, not what is right. Take expected results from the story, the business rules or the person.' };
  }
  const recordingOf = (id: string): Body => { const r = load(id); return clean(r.name, r.steps, { recording_id: id, status: 'finished' }); };
  function getRecording(body: Body): Body {
    const test = optional(body.test, 'test', 200), id = optional(body.recording_id, 'recording_id', 60);
    if (test) { const s = saved(test); return clean(s.recording.options.flowName, s.recording.steps, { test }); }
    if (recording && (!id || id === recording.id)) return { recording_id: recording.id, status: 'recording', steps_so_far: recording.session.steps.length, note: 'The person is still recording.' };
    if (id ?? latest) return recordingOf(id ?? latest!);
    return { status: 'none', note: 'Nothing was recorded in this session yet. Call start_recording, or read a saved test with "test".', saved_tests: discoverModules(root).flatMap((m) => listRecordings(root, m).map((r) => `${m}/${r.name}`)).slice(0, 100) };
  }
  const refOfTest = (test: string) => { const [module, name, more] = test.split('/'); if (!module || !name || more !== undefined) throw bad('test must look like module/name.'); return { module, name }; };
  const saved = (test: string) => { const { module, name } = refOfTest(test); try { return openRecording(root, module, name); } catch (e) { throw new AgentError('NO_TEST', (e as Error).message); } };

  // ---- writing tests
  const DOES = new Set<Step['kind']>(['click', 'dblclick', 'rightclick', 'hover', 'fill', 'select', 'check', 'uncheck']);
  /** Clicks and typing get their second locator, which the test uses only when the first finds nothing, and then reports. */
  function withFallback(s: Step): Step {
    if (s.fallback || s.optional || !s.target || s.target.kind === 'coords' || s.clickStyle !== 'locator' || !DOES.has(s.kind)) return s;
    const second = s.alternatives?.find((a) => a.usable && a.kind !== 'coords' && a.kind !== s.target!.kind);
    return second ? { ...s, fallback: { chain: second.chain } } : s;
  }
  function generateTest(body: Body): Body {
    let r: StoredRecording;
    if (body.steps !== undefined) {
      const l = locked();
      const { width, height } = SIZES[l.size];
      r = { id: `ai-${Date.now().toString(36)}-${randomUUID().slice(0, 6)}`, name: text(body.name, 'name', 100), site: l.site, createdAt: new Date().toISOString(), by: 'ai', size: { width, height }, storageState: !!o.storageState, steps: stepsFrom(body.steps, { startUrl: l.start, mayOpen: mayOpen(l.hosts), seen: l.seen }) };
    } else { const id = optional(body.recording_id, 'recording_id', 60) ?? latest; if (!id) throw new AgentError('NO_RECORDING', 'Nothing was recorded in this session yet. Call start_recording, or give steps.'); r = load(id); }
    if (r.steps.length < 2 && !(Array.isArray(body.checks) && body.checks.length)) throw new AgentError('EMPTY', 'This recording has no steps.');
    const name = optional(body.name, 'name', 100) ?? r.name, module = slug(optional(body.module, 'module', 60) ?? 'recorded'), style = body.style === undefined ? 'flat' : String(body.style);
    if (style !== 'flat' && style !== 'pom') throw bad('style must be flat or pom.');
    if (!module || !slug(name) || name === 'recorded flow') throw bad('Give the test a name that says what it checks.');
    const checks = (Array.isArray(body.checks) ? body.checks : []).map((c, i) => checkFrom(c, i, r.steps.length, () => memory.rules(r.site)));
    const steps = r.steps.map(withFallback).flatMap((s, i) => [s, ...checks.filter((c) => c.after === i + 1).map((c) => ({ ...c.step, page: { ...s.page, tab: s.popup?.tab ?? s.page.tab } }))]).map((s, i) => ({ ...s, id: `step-${i + 1}` }));
    const options: GenerateOptions = { flowName: name, viewport: r.size, style, keepSecrets: false, testIdAttr, ...(r.storageState && o.storageState ? { storageState: o.storageState } : {}) };
    fs.mkdirSync(path.join(root, 'tests', module), { recursive: true });
    const folder = path.join(moduleDirectory(root, module), slug(name)), exists = fs.existsSync(folder);
    if (exists && body.replace !== true) throw new AgentError('EXISTS', `The test ${module}/${slug(name)} exists already. Choose another name, or give replace: true to write over it.`);
    let out: { file: string };
    try { out = exists ? updateRecording(root, { module, name: slug(name), savedAt: openRecording(root, module, slug(name)).recording.savedAt }, steps, options) : saveRecording(root, module, steps, options); }
    catch (e) { if (e instanceof EditedFilesError) throw new AgentError('EDITED_BY_HAND', `${e.message}. Vortex did not write over them. Choose another name, or ask the person.`); throw new AgentError('NOT_WRITTEN', mask((e as Error).message)); }
    const own = steps.filter((s) => s.kind === 'assert'), need = secretsOf(steps, options).map((x) => x.name).filter((n) => !secret(n));
    const unconfirmed = own.filter((s) => sourceOf(s) === 'unconfirmed').length + steps.reduce((n, s) => n + s.suggestions.filter((g) => g.accepted).length, 0);
    wrote(`Wrote the test ${module}/${slug(name)}`);
    return {
      test: `${module}/${slug(name)}`, folder, main_file: out.file, code: mask(fs.readFileSync(out.file, 'utf8')), checks: own.length, unconfirmed_checks: unconfirmed, ...(r.by === 'ai' ? { written_by: 'the connected AI, not recorded by a person' } : {}), weak_steps: weakSteps(steps), steps_with_fallback: steps.flatMap((s, i) => (s.fallback ? [i + 1] : [])),
      ...(need.length ? { missing_secrets: need, secrets_note: 'These values are not saved in the test. Ask the person to write them into the file .env of the project, one NAME=value per line.' } : {}),
      ...(own.length ? {} : { warning: 'This test has no check of a result. Ask the person or read the story for what must be true at the end, then write it again with "checks" and replace: true.' }),
      note: 'Step numbers count the opening of the page as step 1. Private values are hidden in this answer only; the file has what was recorded.',
    };
  }

  // ---- running tests
  /** TEST_... values for a run. */
  const envFor = (steps: Step[], options: GenerateOptions): Record<string, string> => {
    const env = { ...secretsFrom(root), ...typed }, missing = secretsOf(steps, options).map((x) => x.name).filter((n) => !process.env[n] && !env[n]);
    Object.values(env).forEach(neverShow);
    if (missing.length) throw new AgentError('NO_SECRET', `The test needs ${missing.join(', ')}. Ask the person to write it into the file .env of the project, one NAME=value per line. Vortex never shows the values.`);
    return env;
  };
  const fileKey = (directory: string, files: string[]) => files.map((f) => { try { return `${f}:${sha(fs.readFileSync(path.join(directory, f), 'utf8'), 12)}`; } catch { return `${f}:missing`; } }).join('|');
  function start(kind: Job['kind'], test: string, work: (job: Job, id: string) => Promise<Body>): string {
    if ([...jobs.values()].some((j) => !j.result && !j.error)) throw new AgentError('BUSY', 'A test is already running. Wait for it with get_job.');
    const id = `${kind}-${Date.now().toString(36)}-${randomUUID().slice(0, 6)}`, job: Job = { test, kind, phase: 'starting', result: null, error: null, done: Promise.resolve() };
    job.done = work(job, id).then((r) => { job.result = r; }, (e) => { job.error = mask((e as Error).message).slice(0, 1000); }).then(() => { wrote(`${kind === 'run' ? 'Ran' : 'Verified'} the test ${test}: ${job.error ?? job.result?.verdict ?? job.result?.status}`); });
    jobs.set(id, job);
    return id;
  }
  /** Playwright writes texts in quotes. */
  const bare = (v: string | null) => (v === null ? null : mask(v.replace(/^"([\s\S]*)"$/, '$1')));
  const causeOf = (w: NonNullable<Outcome['why']>): Body => ({ step: w.step && mask(w.step), likely_cause: mask(w.title), hint: mask(w.hint), ...(w.expected !== undefined ? { expected: bare(w.expected) } : {}), ...(w.actual !== undefined ? { actual: bare(w.actual) } : {}), ...(w.site.length ? { errors_of_the_website: w.site.map(mask) } : {}) });
  const second = (f: string[]): Body => (f.length ? { fallback_used: f.map(mask), fallback_note: 'These steps did not find their element with the first locator. Tell the person, and correct the test.' } : {});

  async function runTest(body: Body): Promise<Body> {
    const test = text(body.test, 'test', 200), s = saved(test), { steps, options } = s.recording, risky = riskySteps(steps), env = envFor(steps, options);
    // The rules read the recording. A file that was changed since can do something else, so the person decides.
    if (risky.length || s.editedFiles.length) {
      const because = [...risky.map((r) => `step ${r.step}: ${mask(describeStep(steps[r.step - 1]))}`), ...s.editedFiles.map((f) => `${f} was changed after Vortex wrote it`)].slice(0, 10).join('; ');
      const no = await permission(body, `run|${test}|${s.recording.savedAt}|${fileKey(s.directory, s.editedFiles)}`, `Run the test ${test}`, { kind: risky[0]?.risk.kind ?? 'unknown', because });
      if (no) return no;
    }
    const id = start('run', test, async (j) => {
      j.phase = 'the test runs';
      const r = await runSaved(root, s.file, env);
      return { status: r.status, seconds: r.seconds, ...(r.summary ? { last_output: mask(r.summary) } : {}), ...second(r.fallbacks), failed: r.why ? [causeOf(r.why)] : [], pictures: r.pictures.length, report_folder: r.folder, note: r.pictures.length ? 'Pictures of a test run are not shown here, because Vortex cannot check them for private data. The person finds them under Results in the recorder.' : null };
    });
    return getJob({ job_id: id, wait_seconds: body.wait_seconds });
  }

  async function verifyTest(body: Body): Promise<Body> {
    const test = text(body.test, 'test', 200), s = saved(test), { steps, options } = s.recording;
    if (s.editedFiles.length) return { test, verdict: 'COULD NOT RUN', verified: false, reasons: ['The test was changed by hand after Vortex wrote it, so Vortex does not know its main expected value. Put the change into the steps and checks, and write it again with generate_test.'] };
    const env = envFor(steps, options), risky = riskySteps(steps);
    if (risky.length) {
      const no = await permission(body, `verify|${test}|${s.recording.savedAt}`, `Verify the test ${test}: up to ${RUNS + 2} runs`, { kind: risky[0].risk.kind, because: risky.slice(0, 10).map((r) => `each run does step ${r.step}: ${mask(describeStep(steps[r.step - 1]))}`).join('; ') });
      if (no) return no;
    }
    const site = siteOf(steps[0].value ?? steps[0].page.url), id = start('verify', test, async (j, self) => {
      const v = verification(root, self, s.directory, s.name, options, env);
      try {
        const map = new Set((() => { try { return memory.screens(site); } catch { return []; } })().flatMap((x) => x.items.filter((i) => i.by === 'id').map((i) => i.value)));
        const r = await verify({
          steps, run: (copy, what) => { if (closing) throw new AgentError('STOPPED', 'Vortex was ended.'); j.phase = what; return v.run(copy); },
          known: (x) => (x.assertion?.target?.chain.parts ?? []).every((p) => p.kind !== 'testId' || !!lock?.seen.has(p.value) || map.has(plainId(p.value)) || steps.some((y) => y !== x && [y.target, ...y.suggestions.map((g) => g.assertion.target)].some((t) => t?.chain.parts.some((q) => q.kind === 'testId' && q.value === p.value)))),
        });
        if (r.verdict === 'FLAKY' || r.verdict === 'VERIFIED') try { memory.sawTest(site, test, r.verdict === 'FLAKY' ? r.reasons.join(' ') : null); } catch (e) { log(`known_flaky was not written: ${(e as Error).message}`); }
        const out = verdictOf(r, !!options.storageState);
        writeWhole(path.join(v.reports, 'result.json'), JSON.stringify({ at: new Date().toISOString(), test, ...out }, null, 2));
        return out;
      } finally { v.clean(); }
    });
    return getJob({ job_id: id, wait_seconds: body.wait_seconds });
  }
  function verdictOf(r: VerifyResult, signedIn: boolean): Body {
    const safe = (v: string | null) => (v === null ? null : mask(v)), m = r.main;
    return {
      verdict: r.verdict, verified: r.verdict === 'VERIFIED', reasons: r.reasons.map(mask), clean_start: `every run began in a new browser window without cookies or saved data${signedIn ? ', apart from the sign-in that the person saved' : ''}. What earlier runs left on the server cannot be undone from here`,
      main_check: m && { step: m.seq, what: mask(describeStep(m.step)), kind: m.step.assertion!.type, ...(m.step.assertion!.expected !== undefined ? { expected: mask(String(m.step.assertion!.expected)) } : {}), expected_from: m.source },
      runs: r.runs.map((x) => ({ ...x, failed_step: safe(x.failed_step) })), changed_value: r.changed && { from: mask(r.changed.from), to: mask(r.changed.to), test_failed_as_it_should: r.changed.caught },
      ...(r.bug ? { possible_bug: { step: safe(r.bug.step), expected: bare(r.bug.expected), expected_from: r.bug.source, website_shows: bare(r.bug.actual), evidence: r.bug.evidence.map(mask), pictures: r.bug.pictures }, bug_note: 'The expected result does not come from the website, so the website may be wrong. When the person confirms the fault, keep it with "remember". Do not change the expected value to make the test pass. Tell the person.' } : {}), ...second(r.fallbacks),
    };
  }
  async function getJob(body: Body): Promise<Body> {
    const id = text(body.job_id, 'job_id', 80), j = jobs.get(id);
    if (!j) throw new AgentError('NO_JOB', 'There is no such job in this session.');
    await waitFor(j.done, Math.min(MAX_WAIT_S, Math.max(0, body.wait_seconds === undefined ? 25 : Number(body.wait_seconds) || 0)) * 1000);
    if (j.error) return { job_id: id, finished: true, test: j.test, ...(j.kind === 'verify' ? { verdict: 'COULD NOT RUN', verified: false, reasons: [j.error] } : { status: 'error', last_output: j.error }) };
    return j.result ? { job_id: id, finished: true, test: j.test, ...j.result } : { job_id: id, finished: false, test: j.test, status: 'running', now: j.phase, note: 'Still running. Call get_job with this job_id.' };
  }

  // ---- memory: what the person confirmed, and what was seen
  const siteFor = (body: Body): string => { const s = optional(body.site, 'site', 200); return s ? siteOf(/^https?:/.test(s) ? s : `https://${s}`) : locked().site; };
  const hide = <T>(v: T): T => JSON.parse(JSON.stringify(v), (_k, x) => (typeof x === 'string' ? mask(x) : x)) as T; // the person may have written private data by hand
  function readMemory(body: Body): Body {
    const site = siteFor(body), about = body.about === undefined ? null : (String(body.about) as Topic), one = optional(body.screen, 'screen', 200);
    if (about && !TOPICS.includes(about)) throw bad(`about must be one of: ${TOPICS.join(', ')}.`);
    const cited = new Set(testsOf(root, site).flatMap((t) => t.steps.flatMap((s) => (s.comment ?? '').match(/\brule-[0-9a-f]{8}\b/g) ?? []))), want = (t: Topic) => !about || about === t, screens = want('screen_map') ? memory.screens(site) : [];
    return hide({
      site, ...(want('business_rules') ? { business_rules: memory.rules(site).map((r) => ({ ...r, has_test: cited.has(r.id) })) } : {}), ...(want('past_bugs') ? { past_bugs: memory.bugs(site) } : {}), ...(want('known_flaky') ? { known_flaky: memory.flaky(site) } : {}),
      ...(want('screen_map') ? { screen_map: one ? screens.filter((x) => x.name.toLowerCase() === one.toLowerCase()) : screens.map((x) => ({ name: x.name, last_seen: x.last_seen, elements: x.items.length, looked_at_in: x.conditions })) } : {}),
      folder: path.dirname(memory.file(site, 'business_rules')), note: 'Only business_rules say what is right. The screen map says what exists. The person can change these files by hand.',
    });
  }
  /** Nothing gets into the rules or the bugs unless the person allows exactly these words. */
  async function change(body: Body, site: string, what: string, because: string, act: () => void, done: Body): Promise<Body> {
    await chrome();
    const no = await permission(body, `memory|${site}|${what}|${because}`, what, { kind: 'memory', because });
    if (no) return no;
    act();
    return { approved_by_person: true, ...done };
  }
  async function remember(body: Body): Promise<Body> {
    const site = siteFor(body), screen = optional(body.screen, 'screen', 100);
    if (body.what === 'business_rule') {
      const rule: Rule = memory.makeRule(text(body.text, 'text', 400), screen);
      if (hasMask(rule.text)) throw new AgentError('PRIVATE', 'This rule holds private data such as a phone number or an email. Write it without that.');
      if (memory.rules(site).some((r) => r.id === rule.id)) return { remembered: rule.id, note: 'This rule was there already.' };
      return change(body, site, `Remember the business rule: "${rule.text}"`, `tests will take it as right${rule.screen ? `, for the page "${rule.screen}"` : ''}`, () => memory.putRule(site, rule), { remembered: rule.id, note: 'For checks, use expected_from "business_rules" with this id as "rule".' });
    }
    if (body.what !== 'past_bug') throw bad('what must be business_rule or past_bug.');
    const id = optional(body.id, 'id', 40);
    if (id) {
      const old = memory.bugs(site).find((b) => b.id === id), status = body.status;
      if (!old) throw new AgentError('NOT_FOUND', `There is no past bug ${id}.`);
      if (status !== 'fixed' && status !== 'open') throw bad('With id, give status: open or fixed.');
      return change(body, site, `Mark the bug "${old.title}" as ${status}`, 'it changes the list of past bugs', () => memory.putBug(site, { ...old, status }), { remembered: id });
    }
    const from = String(body.expected_from);
    if (!['story', 'business_rules', 'person'].includes(from)) throw bad('expected_from must be story, business_rules or person. A bug needs an expected result that does not come from the website.');
    const bug: Bug = memory.makeBug({ title: text(body.text, 'text', 200), screen, expected: text(body.expected, 'expected', 300), actual: text(body.actual, 'actual', 300), expected_from: from, test: optional(body.test, 'test', 200) });
    return change(body, site, `Remember the bug: "${bug.title}"`, `expected "${bug.expected}", the website shows "${bug.actual}"`, () => memory.putBug(site, bug), { remembered: bug.id });
  }
  async function forget(body: Body): Promise<Body> {
    const site = siteFor(body), id = text(body.id, 'id', 40), old = memory.rules(site).find((r) => r.id === id)?.text ?? memory.bugs(site).find((b) => b.id === id)?.title;
    if (!old) throw new AgentError('NOT_FOUND', `There is no rule and no past bug ${id}.`);
    return change(body, site, `Forget: "${mask(old)}"`, 'it is taken out of the memory of this website', () => memory.drop(site, id), { forgotten: id });
  }
  async function suggestCases(body: Body): Promise<Body> {
    const site = siteFor(body), name = optional(body.screen, 'screen', 200) ?? await alone('Reading the page', async (l) => screenName((await take(l, false)).read.url)), all = memory.screens(site), found = all.find((x) => x.name.toLowerCase() === name.toLowerCase());
    if (!found) throw new AgentError('NO_SCREEN', `Vortex has not seen a page "${name}" of this website. ${all.length ? `Known: ${all.slice(0, 40).map((x) => x.name).join(', ')}.` : 'Open it and call get_screen.'}`);
    const tests = testsOf(root, site);
    return { screen: found.name, last_seen: found.last_seen, ...suggest({ screen: found, tests, rules: memory.rules(site), bugs: memory.bugs(site), flaky: memory.flaky(site) }), tests_read: tests.length, note: 'These are gaps, not cases. Turn them into cases. Take every expected result from the story, the business rules or the person, and ask when there is none. If the website differs, report a POSSIBLE APP BUG. "#" in an id stands for a number. Vortex knows only what was on the page while an AI looked.' };
  }

  const tools: Record<string, (b: Body) => unknown> = {
    list_devices: listDevices, lock_device: lockDevice, release_device: releaseDevice, get_screen: getScreen, do_action: act, get_locators: getLocators, check_screen: checkScreen, compare_screens: compareScreens, set_condition: setCondition, get_logs: getLogs,
    start_recording: startRecording, stop_recording: stopRecording, get_recording: getRecording, generate_test: generateTest, run_test: runTest, verify_test: verifyTest, get_job: getJob, suggest_cases: suggestCases, read_memory: readMemory, remember, forget,
  };
  return {
    async call(name: string, body: Body = {}): Promise<Body> {
      if (!Object.hasOwn(tools, name)) throw new AgentError('NOT_FOUND', 'There is no such tool.');
      try { return (await tools[name](body)) as Body; }
      catch (e) { if (e instanceof AgentError) throw new AgentError(e.code, mask(e.message).slice(0, 2000)); log(String((e as Error).stack)); throw new AgentError('FAILED', mask((e as Error).message.split('\n')[0]).slice(0, 500)); }
    },
    /** For tests: the person's side. */
    window: view, recorder: () => recording?.session ?? null, tab: () => lock?.tab ?? null,
    async close() {
      closing = true;
      if (recording) { recording.stop(); await Promise.race([recording.stopped, new Promise((r) => setTimeout(r, 5000))]); }
      await Promise.all([...jobs.values()].map((j) => waitFor(j.done, 10_000)));
      await releaseDevice().catch(() => {});
      await browser?.close().catch(() => {});
    },
  };
}
export type Agent = ReturnType<typeof createAgent>;
