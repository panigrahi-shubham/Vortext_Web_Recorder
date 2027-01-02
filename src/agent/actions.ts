// One action of the connected AI: what it would do, in words and as a rule check, and then the click itself.
import type { ElementHandle, Page } from 'playwright';
import { getHandle } from '../locators/verify';
import { nameOf, type PageNode, type PageRead } from './collect';
import type { LocatorChain } from '../types';
import { AgentError, bad } from './errors';
import { chainFrom, findOne, type Found } from './locators';
import { changedAround, findAgain, type Look } from './look';
import { mask, maskUrl, neverShow } from './privacy';
import { riskOfClick, riskOfEnter, riskOfLink, rowOf, type Risk } from './risk';
import { SECRET_NAME } from './steps';

type Body = Record<string, unknown>;
export const ACTIONS = ['click', 'double_click', 'right_click', 'hover', 'type', 'select', 'press', 'scroll', 'back', 'reload', 'open_page'] as const;
export interface Plan { what: string; /** The exact action: an approval holds for this only. */ key: string; risk: Risk | null; found?: Found; /** The content moves because of the action itself. */ moves?: boolean; run(): Promise<unknown> }
export interface PlanDeps { page: Page; /** For a relative address, when the browser shows no page of the website. */ base?: string; last: Look | null; now: Look; mayOpen(url: string): boolean; secret(name: string): string | undefined }

const LIMIT = { timeout: 5000 };
const short = (e: unknown) => mask((e as Error).message.replace(/\u001b\[[0-9;]*m/g, '').split('\n').filter((l) => l.trim() && !/^\s*(?:- )?(?:waiting|attempting|retrying|scrolling|done scrolling)/i.test(l)).slice(0, 3).join(' ')).slice(0, 300);

export function chainsFrom(body: Body) {
  if (body.fallbacks !== undefined && (!Array.isArray(body.fallbacks) || body.fallbacks.length > 5)) throw bad('fallbacks must be a list of at most 5 locators.');
  return [chainFrom(body.locator, 'locator'), ...((body.fallbacks as unknown[] | undefined) ?? []).map((f, i) => chainFrom(f, `fallbacks[${i}]`))];
}
/** "Nothing found" helps more when it says how the element with these words is found. */
function withHint(e: unknown, chain: LocatorChain, nodes: PageNode[]): unknown {
  const words = chain.parts.flatMap((p) => ('value' in p && typeof p.value === 'string' ? [p.value] : 'name' in p && typeof p.name === 'string' ? [p.name] : []));
  const same = nodes.filter((n) => n.role && n.name && words.includes(n.name) && mask(n.name) === n.name);
  return e instanceof AgentError && e.code === 'NOT_FOUND' && same.length === 1 ? new AgentError(e.code, `${e.message} On this page, { "by": "role", "role": "${same[0].role}", "name": "${same[0].name}" } finds an element with this name.`) : e;
}
/** The element that the AI means, on the page as it is now. */
export async function chosen(body: Body, d: Pick<PlanDeps, 'page' | 'last' | 'now'>): Promise<{ node: PageNode; found?: Found } | null> {
  const nodes = d.now.read.nodes;
  if (body.locator !== undefined) {
    const chains = chainsFrom(body), found = await findOne(d.page, chains).catch((e) => { throw withHint(e, chains[0], nodes); }), node = nodes.find((n) => n.tid === found.tid && d.now.read.frames[n.frame] === found.frame);
    if (!node) throw new AgentError('PAGE_CHANGED', 'The page changed while Vortex looked for the element. Nothing was done. Call get_screen.');
    return { node, found };
  }
  if (body.element === undefined) return null;
  if (!d.last) throw new AgentError('LOOK_FIRST', 'Call get_screen before you act, so that you choose from what is on the page.');
  if (body.screen_id !== undefined && body.screen_id !== d.last.id) throw new AgentError('PAGE_CHANGED', 'That is not the last page you were given. Call get_screen again.');
  const m = /^e(\d+)$/.exec(String(body.element)), old = m ? d.last.read.nodes[Number(m[1]) - 1] : undefined;
  if (!old) throw new AgentError('NO_ELEMENT', `There is no element ${String(body.element).slice(0, 20)} on the last page. Call get_screen.`);
  const node = findAgain(d.last.read, old, d.now.read);
  if (!node) throw new AgentError('PAGE_CHANGED', 'The page changed since you looked at it, and this element is gone or is called something else. Nothing was done. Call get_screen again.');
  return { node };
}
const nodeAt = async (page: Page, read: PageRead, x: number, y: number): Promise<PageNode | undefined> => {
  const tid = await page.evaluate(`(function(x,y){var e=document.elementFromPoint(x,y);for(;e&&e.shadowRoot;){var d=e.shadowRoot.elementFromPoint(x,y);if(!d||d===e)break;e=d}return e?window.__tphub.register(e):0})(${x},${y})`) as number;
  return read.nodes.find((n) => n.tid === tid && n.frame === 0);
};
const focused = async (page: Page, read: PageRead) => { const tid = await page.evaluate('(function(){var e=document.activeElement;for(;e&&e.shadowRoot&&e.shadowRoot.activeElement;)e=e.shadowRoot.activeElement;return e&&e!==document.body?window.__tphub.register(e):0})()') as number; return read.nodes.find((n) => n.tid === tid && n.frame === 0); };

export async function planAction(body: Body, d: PlanDeps): Promise<Plan> {
  const { page, now } = d, kind = body.action as (typeof ACTIONS)[number], { nodes, size } = now.read;
  const title = (n: PageNode) => { const m = now.masked[n.id]; return (m.name || m.text || m.placeholder || mask(nameOf(n))).slice(0, 80); };
  const print = (n: PageNode) => `${n.tag}|${n.role}|${n.testId}|${nameOf(n)}|${n.href}`;
  const risky = (n: PageNode, risk: Risk | null) => { const row = risk && rowOf(nodes, n); return { risk, row, beside: row ? `, next to "${mask(row).slice(0, 160)}"` : '' }; };
  const on = async (n: PageNode, act: (h: ElementHandle) => Promise<unknown>) => {
    const h = await getHandle(now.read.frames[n.frame], n.tid);
    if (!h) throw new AgentError('PAGE_CHANGED', 'The element disappeared. Nothing was done. Call get_screen again.');
    try { await act(h); } catch (e) { throw new AgentError('NOT_DONE', `The browser could not do this on "${title(n)}": ${short(e)}. Look at the page: something may cover the element, or it may be switched off.`); } finally { await h.dispose().catch(() => {}); }
  };
  if (!ACTIONS.includes(kind)) throw bad(`action must be one of: ${ACTIONS.join(', ')}.`);
  if (kind === 'back') return { what: 'Go back', key: 'back', risk: null, run: () => page.goBack({ waitUntil: 'commit', ...LIMIT }) };
  if (kind === 'reload') return { what: 'Load the page again', key: 'reload', risk: null, run: () => page.reload({ waitUntil: 'commit', timeout: 20_000 }) };
  if (kind === 'open_page') {
    let url: string;
    try { url = new URL(String(body.url), d.base ?? page.url()).href; } catch { throw bad('url is not an address.'); }
    if (!d.mayOpen(url)) throw new AgentError('OTHER_SITE', 'This address belongs to another website than the one under test. lock_device can name more websites in also_allowed.');
    return { what: `Open ${maskUrl(url)}`, key: `open|${url}`, risk: riskOfLink(url), run: () => page.goto(url, { waitUntil: 'commit', timeout: 20_000 }).catch((e) => { throw new AgentError('NOT_OPENED', `The page could not be opened: ${short(e).replace(/ (?:at http|Call log:).*$/, '')}`); }) };
  }
  const pick = await chosen(body, d), n = pick?.node, found = pick?.found;
  if (kind === 'scroll') {
    const dirs = { down: [0, 1], up: [0, -1], right: [1, 0], left: [-1, 0] } as const, direction = String(body.direction ?? 'down') as keyof typeof dirs;
    if (!Object.hasOwn(dirs, direction)) throw bad('direction must be down, up, left or right.');
    const [dx, dy] = dirs[direction], r = n?.rect ?? { x: 0, y: 0, w: size.width, h: size.height }, x = Math.min(size.width - 2, Math.max(1, r.x + r.w / 2)), y = Math.min(size.height - 2, Math.max(1, r.y + r.h / 2));
    return { what: `Scroll ${direction}${n ? ` in "${title(n)}"` : ''}`, key: `scroll|${direction}`, risk: null, moves: true, run: async () => { await page.mouse.move(x, y); await page.mouse.wheel(dx * 0.7 * Math.min(r.w, size.width), dy * 0.7 * Math.min(r.h, size.height)); } };
  }
  if (kind === 'press') {
    const key = String(body.key ?? '');
    if (!/^(?:(?:Control|Shift|Alt|Meta|ControlOrMeta)\+)*(?:[A-Za-z0-9]|[A-Z][A-Za-z]+\d{0,2})$/.test(key)) throw bad('key must be a key such as Enter, Escape, Tab or ArrowDown.');
    const at = n ?? await focused(page, now.read), enter = /(?:Enter|Space)$/.test(key), { risk, row, beside } = at && enter ? risky(at, riskOfEnter(nodes, at)) : { risk: null, row: null, beside: '' };
    return { what: `Press ${key}${at ? ` in "${title(at)}"` : ''}${beside}`, key: `press|${key}|${at ? print(at) : ''}|${row ?? ''}`, risk, found, run: () => (n ? on(n, (h) => h.press(key, LIMIT)) : page.keyboard.press(key)) };
  }
  if (!n) {
    // ---- a point: last choice
    if (kind !== 'click') throw bad(`${kind} needs an element (for example "e12") or a locator.`);
    if (![body.x, body.y].every((v) => typeof v === 'number' && Number.isFinite(v) && v >= 0)) throw bad('Give an element (for example "e12"), a locator, or x and y in the last picture.');
    if (!body.expect) throw bad('A click on a point needs "expect": what must be true after it (text, gone, or picture_changes: true). Only that shows whether it hit the right thing.');
    if (!d.last) throw new AgentError('LOOK_FIRST', 'Call get_screen first, so that you choose the point in a picture.');
    const scale = d.last.picture ? d.last.read.size.width / d.last.picture.width : 1, x = Math.round(Number(body.x) * scale), y = Math.round(Number(body.y) * scale);
    if (x >= size.width || y >= size.height) throw bad('That point is outside the picture.');
    if (d.last.read.size.width !== size.width || d.last.read.size.height !== size.height) throw new AgentError('PAGE_CHANGED', 'The window has another size than in the last picture. Nothing was done. Call get_screen again.');
    if (d.last.url !== now.url || changedAround(d.last, now, x, y) > 0.03) throw new AgentError('PAGE_CHANGED', 'The page looks different around this point than in the last picture. Nothing was done. Call get_screen again.');
    if (now.read.foreign.some((b) => x >= b.x && x < b.x + b.w && y >= b.y && y < b.y + b.h)) throw new AgentError('OTHER_SITE', 'At this point the page shows a part of another website, such as a payment form or an advertisement. Vortex does not click there. Ask the person.');
    const at = await nodeAt(page, now.read, x, y);
    // A canvas or a video has no words: nobody can tell what a click there does.
    const r = at?.opaque ? { kind: 'unknown' as const, because: 'this is a drawing, so nobody can tell what a click there does' } : at ? riskOfClick(nodes, at) : null, { risk, row, beside } = at ? risky(at, r) : { risk: r, row: null, beside: '' };
    return { what: `Click the point ${x}, ${y}${at ? ` ("${title(at)}")` : ''}${beside}`, key: `point|${x},${y}|${at ? print(at) : ''}|${row ?? ''}`, risk, run: () => page.mouse.click(x, y) };
  }
  if (kind === 'type') {
    if (n.kind !== 'field' && !(n.kind === 'select' && n.tag === 'input')) throw new AgentError('NOT_A_FIELD', `"${title(n)}" is not a text field.`);
    let value = body.text;
    if (body.secret_name !== undefined) {
      const name = String(body.secret_name);
      if (!SECRET_NAME.test(name)) throw bad('secret_name must be the name of a TEST_... or VORTEX_SECRET_... variable.');
      value = d.secret(name);
      if (!value) throw new AgentError('NO_SECRET', `${name} is not set. Ask the person to write it into the file .env of the project. Vortex never shows its value.`);
      neverShow(value as string);
    } else if (n.secret) throw new AgentError('SECRET_FIELD', 'This is a password field. Use secret_name, so that the password is not part of the conversation. The person can write TEST_PASSWORD=... into the file .env of the project.');
    if (typeof value !== 'string' || value.length > 2000) throw bad('Give the text to type (up to 2000 characters, "" empties the field), or secret_name.');
    const typed = value;
    return { what: `${typed ? 'Type into' : 'Empty'} "${title(n)}"`, key: `type|${print(n)}`, risk: null, found, run: () => on(n, (h) => h.fill(typed, LIMIT)) };
  }
  if (kind === 'select') {
    if (n.tag !== 'select') throw new AgentError('NOT_A_LIST', `"${title(n)}" is not a list of the browser. Click it, and then the entry.`);
    const options = (Array.isArray(body.options) ? body.options : [body.option]).map(String);
    if (!options.every((o) => n.options.includes(o))) throw bad(`option must be one of: ${n.options.map(mask).join(' | ')}.`);
    return { what: `Choose "${options.join(', ')}" in "${title(n)}"`, key: `select|${print(n)}|${options.join('|')}`, risk: null, found, run: () => on(n, (h) => h.selectOption(options.map((label) => ({ label })), LIMIT)) };
  }
  if (kind === 'hover') return { what: `Point at "${title(n)}"`, key: `hover|${print(n)}`, risk: null, found, run: () => on(n, (h) => h.hover(LIMIT)) };
  const { risk, row, beside } = risky(n, kind === 'right_click' ? null : riskOfClick(nodes, n));
  return {
    what: `${{ click: 'Click', double_click: 'Double-click', right_click: 'Right-click' }[kind]} "${title(n)}"${beside}`, key: `${kind}|${print(n)}|${row ?? ''}`, risk, found,
    run: () => on(n, (h) => (kind === 'double_click' ? h.dblclick(LIMIT) : h.click({ ...LIMIT, ...(kind === 'right_click' ? { button: 'right' as const } : {}) }))),
  };
}
