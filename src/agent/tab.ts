// The browser window of the connected AI. It is not the recorder: nothing on the page is intercepted and no toolbar is
// shown. It follows new tabs, answers the small boxes of the browser, and keeps the errors of the website.
import type { Browser, BrowserContext, BrowserContextOptions, Page } from 'playwright';
import { buildInitScript } from '../recorder/inject';
import { NetworkTracker } from '../recorder/settle';
import { SHIFTS } from './collect';
import { createConditions } from './conditions';
import { mask, maskUrl } from './privacy';

export const SIZES = {
  desktop: { width: 1280, height: 800, touch: false, what: 'a window on a computer' },
  tablet: { width: 820, height: 1180, touch: true, what: 'a window with the size and the touch of a tablet' },
  phone: { width: 390, height: 844, touch: true, what: 'a window with the size and the touch of a phone' },
} as const;
export type SizeName = keyof typeof SIZES;

export interface SiteError { at: number; kind: 'script' | 'console' | 'request' | 'server'; what: string; own: boolean }
export interface Popup { type: string; message: string; answered: 'accept' | 'dismiss' }
const MAX_ERRORS = 200;

export async function openTab(browser: Browser, o: { size: SizeName; testIdAttr: string; storageState?: BrowserContextOptions['storageState']; mayOpen(url: string): boolean }) {
  const { touch, width, height } = SIZES[o.size], size = { width, height };
  const context: BrowserContext = await browser.newContext({ viewport: size, hasTouch: touch, acceptDownloads: true, ...(o.storageState ? { storageState: o.storageState } : {}) });
  await context.addInitScript({ content: buildInitScript({ testIdAttr: o.testIdAttr, capture: false, ui: false }) });
  await context.addInitScript({ content: SHIFTS });
  const trackers = new WeakMap<Page, NetworkTracker>(), errors: SiteError[] = [], popups: Popup[] = [], news: string[] = [];
  /** What the AI wants to answer, and the words of the box that it has read. */
  let answer: { action: 'accept' | 'dismiss'; text: string | null; prompt?: string } = { action: 'dismiss', text: null }, current: Page, quiet = false;
  const note = (e: Omit<SiteError, 'at'>) => { if (errors.length < MAX_ERRORS) errors.push({ ...e, what: mask(e.what.replace(/https?:\/\/\S+/g, maskUrl)).slice(0, 300), at: Date.now() }); };
  const own = (url: string) => !url || /^(?:about|blob|data):/.test(url) || o.mayOpen(url);

  function wire(p: Page) {
    if (trackers.has(p)) return;
    const t = new NetworkTracker();
    t.attach(p); trackers.set(p, t);
    p.on('pageerror', (e) => note({ kind: 'script', what: e.message.split('\n')[0], own: true }));
    p.on('console', (m) => { if (m.type() === 'error' && !/^Failed to load resource/.test(m.text())) note({ kind: 'console', what: m.text(), own: own(m.location().url) }); });
    p.on('requestfailed', (r) => { const why = r.failure()?.errorText ?? 'failed'; if (!/ERR_ABORTED/.test(why)) note({ kind: 'request', what: `${r.method()} ${r.url()}: ${why}`, own: own(r.url()) }); });
    p.on('response', (r) => { if (r.status() >= 400) note({ kind: 'server', what: `${r.request().method()} ${r.url()}: answer ${r.status()}`, own: own(r.url()) }); });
    p.on('dialog', async (d) => {
      const type = d.type(), words = d.message();
      // "alert" and "leave this page?" have nothing to decide. A question is accepted only when the AI has read these words before.
      const yes = type === 'alert' || type === 'beforeunload' || answer.action === 'accept' && answer.text === words;
      popups.push({ type, message: words, answered: yes ? 'accept' : 'dismiss' });
      await (yes ? d.accept(type === 'prompt' ? answer.prompt : undefined) : d.dismiss()).catch(() => {});
    });
    p.on('download', (d) => { news.push(`The website offered the file "${mask(d.suggestedFilename())}" for download. Vortex did not keep it.`); void d.cancel().catch(() => {}); });
    p.on('filechooser', () => news.push('The website asks for a file. An AI cannot choose one here: ask the person to record this step.'));
    p.on('close', () => { if (p === current && !quiet) { const left = context.pages().at(-1); if (left) { current = left; news.push('The tab was closed. You are on the tab before it.'); } } });
    p.on('crash', () => note({ kind: 'script', what: 'The page crashed', own: true }));
  }
  const conditions = createConditions({ context, size, page: () => current, busy: (on) => { quiet = on; }, open: async (url) => { current = await context.newPage(); wire(current); await conditions.follow(current); await current.goto(url, { waitUntil: 'domcontentloaded' }); } });
  context.on('page', (p) => {
    wire(p);
    if (!current || quiet) return;
    current = p; news.push('A new tab has opened. You are on it now.');
    void conditions.follow(p).catch(() => {});
  });
  quiet = true;
  current = await context.newPage();
  quiet = false;
  return {
    context, size, conditions, errors, popups, news,
    page: () => current,
    pending: () => trackers.get(current)?.activeCount() ?? 0,
    answerWith: (a: typeof answer) => { answer = a; },
    close: () => context.close().catch(() => {}),
  };
}
export type Tab = Awaited<ReturnType<typeof openTab>>;
