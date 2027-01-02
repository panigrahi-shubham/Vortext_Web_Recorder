// Conditions that a test needs now and then: no network, a slow one, a tab in the background, a new visitor, a dark or a
// narrow window, large letters. They hold only for the browser window of the connected AI, and they always end again.
import type { BrowserContext, CDPSession, Page } from 'playwright';
import { AgentError } from './errors';

export const CONDITIONS = ['offline', 'slow_network', 'background', 'tab_closed', 'signed_out', 'dark_mode', 'large_text', 'narrow'] as const;
export type Condition = (typeof CONDITIONS)[number];
const PAUSED = (hidden: boolean) => `(function () {
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: function () { return '${hidden ? 'hidden' : 'visible'}'; } });
  Object.defineProperty(document, 'hidden', { configurable: true, get: function () { return ${hidden}; } });
  ${hidden ? "window.dispatchEvent(new Event('blur'));" : ''}
  document.dispatchEvent(new Event('visibilitychange'));
  ${hidden ? '' : "window.dispatchEvent(new Event('focus'));"}
})()`;

export interface Tab { context: BrowserContext; page(): Page; /** Opens a new tab and makes it the one under test. */ open(url: string): Promise<void>; size: { width: number; height: number }; busy: (on: boolean) => void }

export function createConditions(tab: Tab) {
  /** How to undo each active condition. */
  const active = new Map<Condition, () => Promise<unknown>>();
  const sessions = new WeakMap<Page, Promise<CDPSession>>();
  const cdp = (page: Page) => { const s = sessions.get(page) ?? tab.context.newCDPSession(page); sessions.set(page, s); return s; };
  const network = async (page: Page, slow: boolean) => {
    const c = await cdp(page);
    await c.send('Network.enable');
    await c.send('Network.emulateNetworkConditions', { offline: false, latency: slow ? 800 : 0, downloadThroughput: slow ? 40_000 : -1, uploadThroughput: slow ? 20_000 : -1 });
  };
  const letters = async (page: Page, size: number) => (await cdp(page)).send('Page.setFontSizes', { fontSizes: { standard: size, fixed: Math.round(size * 0.82) } });

  const api = {
    active: () => [...active.keys()],
    away: () => active.has('background') || active.has('tab_closed'),
    async set(c: Condition): Promise<string> {
      if (active.has(c)) return 'This condition is already active.';
      if (api.away()) throw new AgentError('AWAY', `The page is away (${api.active().join(', ')}). Call set_condition "normal" first.`);
      const page = tab.page();
      switch (c) {
        case 'offline':
          await tab.context.setOffline(true); active.set(c, () => tab.context.setOffline(false));
          return 'The browser has no network now. What is already on the page stays.';
        case 'slow_network':
          await network(page, true); active.set(c, () => network(tab.page(), false));
          return 'Every request takes 0.8 s longer, with about 320 kbit/s.';
        case 'background': {
          await page.evaluate(PAUSED(true)); await (await cdp(page)).send('Page.setWebLifecycleState', { state: 'frozen' });
          active.set(c, async () => { await (await cdp(page)).send('Page.setWebLifecycleState', { state: 'active' }); await page.evaluate(PAUSED(false)); });
          return 'The tab is in the background and stands still, as on a phone. Wait as long as you like, then call this with "normal" and look at the page.';
        }
        case 'tab_closed': {
          const url = page.url();
          tab.busy(true);
          await page.close({ runBeforeUnload: false });
          active.set(c, async () => { await tab.open(url); tab.busy(false); });
          return 'The tab is closed. "normal" opens the same address in a new tab: cookies and saved data are kept, what was only in the tab is lost.';
        }
        case 'signed_out': {
          const kept = await tab.context.storageState(), stores = await page.evaluate('JSON.stringify(sessionStorage)') as string;
          await tab.context.clearCookies(); await tab.context.setStorageState({ cookies: [], origins: [] }); await page.evaluate('sessionStorage.clear()'); await page.reload({ waitUntil: 'domcontentloaded' });
          active.set(c, async () => { await tab.context.setStorageState(kept); await tab.page().evaluate(`(function (d) { sessionStorage.clear(); Object.keys(d).forEach(function (k) { sessionStorage.setItem(k, d[k]); }); })(${stores})`); await tab.page().reload({ waitUntil: 'domcontentloaded' }); });
          return 'Cookies and saved data of this browser window are put aside and the page was loaded again, as for a new visitor. "normal" brings them back.';
        }
        case 'dark_mode':
          await page.emulateMedia({ colorScheme: 'dark' }); active.set(c, () => tab.page().emulateMedia({ colorScheme: null }));
          return 'The page is told that the person prefers dark colours. It changes only when the website supports that.';
        case 'large_text':
          await letters(page, 24); active.set(c, () => letters(tab.page(), 16));
          return 'The letters of the browser are 1.5 times as large, as in the settings for people who see less. A website that sets its sizes in pixels does not follow.';
        case 'narrow':
          await page.setViewportSize({ width: 320, height: tab.size.height }); active.set(c, () => tab.page().setViewportSize(tab.size));
          return 'The window is 320 pixels wide, as on the smallest phones.';
      }
    },
    /** A new tab takes over what belongs to a tab. */
    async follow(page: Page): Promise<void> {
      if (active.has('slow_network')) await network(page, true);
      if (active.has('dark_mode')) await page.emulateMedia({ colorScheme: 'dark' });
      if (active.has('large_text')) await letters(page, 24);
      if (active.has('narrow')) await page.setViewportSize({ width: 320, height: tab.size.height });
    },
    async restore(): Promise<{ restored: Condition[]; failed: { condition: Condition; why: string }[] }> {
      const restored: Condition[] = [], failed: { condition: Condition; why: string }[] = [];
      // The tab comes back first: the others need it. The network after that, so that a page can be loaded again.
      const order = [...active.keys()].sort((a, b) => rank(a) - rank(b));
      for (const c of order) {
        try { await active.get(c)!(); active.delete(c); restored.push(c); } catch (e) { failed.push({ condition: c, why: (e as Error).message.split('\n')[0] }); }
      }
      return { restored, failed };
    },
  };
  return api;
}
const rank = (c: Condition) => ['offline', 'background', 'tab_closed'].indexOf(c) + 1 || 9;
export type Conditions = ReturnType<typeof createConditions>;
