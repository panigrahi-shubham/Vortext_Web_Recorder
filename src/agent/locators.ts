// Locators between the connected AI and Vortex. The ranking is the one of the recorder: test id, accessibility label,
// visible text, relative position, and a point on the page last. Two elements that match are never a match.
import type { Frame, Page } from 'playwright';
import { describeChain, renderChain, toLocator } from '../locators/render';
import { chooseLocator } from '../locators/verify';
import type { ElementDescriptor, LocatorChain, LocatorPart, RankedCandidate, TargetRef, TextMatch } from '../types';
import { AgentError, bad } from './errors';
import { hasMask, mask } from './privacy';

type Body = Record<string, unknown>;
export const SIMPLE = ['test_id', 'role', 'label', 'placeholder', 'text', 'alt', 'title', 'css'] as const;
type Simple = (typeof SIMPLE)[number];
const KIND: Record<Exclude<Simple, 'role' | 'css'>, LocatorPart['kind']> = { test_id: 'testId', label: 'label', placeholder: 'placeholder', text: 'text', alt: 'altText', title: 'title' };

const word = (v: unknown, name: string): string => {
  if (typeof v !== 'string' || !v.trim() || v.length > 500) throw bad(`${name} must be a text of 1 to 500 characters.`);
  if (hasMask(v)) throw bad(`${name} uses a value that Vortex has hidden. Use another locator.`);
  return v;
};
function match(el: Body, key: 'value' | 'name', where: string, needed: boolean): TextMatch | undefined {
  const pattern = el[`${key}_pattern`];
  if (pattern !== undefined) {
    const regex = word(pattern, `${where}.${key}_pattern`);
    try { new RegExp(regex); } catch { throw bad(`${where}.${key}_pattern is not a valid regular expression.`); }
    return { regex, ...(el.ignore_case === true ? { flags: 'i' } : {}) };
  }
  return el[key] === undefined && !needed ? undefined : word(el[key], `${where}.${key}`);
}
function part(el: Body, where: string): LocatorPart {
  const by = String(el.by);
  const exact = el.exact === false ? {} : { exact: true };
  if (by === 'role') { const name = match(el, 'name', where, false); return { kind: 'role', role: word(el.role, `${where}.role`), ...(name !== undefined ? { name, ...(typeof name === 'string' ? exact : {}) } : {}) }; }
  if (by === 'css') return { kind: 'css', selector: word(el.value, `${where}.value`) };
  if (by === 'test_id') return { kind: 'testId', value: word(el.value, `${where}.value`) };
  if (!(by in KIND)) throw bad(`${where}.by must be one of: ${SIMPLE.join(', ')}, row.`);
  const value = match(el, 'value', where, true)!;
  return { kind: KIND[by as 'label'] as 'label', value, ...(typeof value === 'string' ? exact : {}) };
}

/** A locator given by the AI. `row` is one item of a list: { by: "row", role, row_text, inside? }. */
export function chainFrom(raw: unknown, where: string): LocatorChain {
  const el = (raw ?? {}) as Body, frames = el.frames === undefined ? [] : (Array.isArray(el.frames) ? el.frames : []).map((f, i) => word(f, `${where}.frames[${i}]`)), parts: LocatorPart[] = [];
  if (el.by === 'row') {
    parts.push(el.row_css !== undefined ? { kind: 'css', selector: word(el.row_css, `${where}.row_css`) } : el.row_test_id !== undefined ? { kind: 'testId', value: word(el.row_test_id, `${where}.row_test_id`) } : { kind: 'role', role: word(el.role, `${where}.role (for example row or listitem)`) });
    parts.push({ kind: 'filter', hasText: word(el.row_text, `${where}.row_text`) });
    if (el.inside !== undefined) parts.push(part((el.inside ?? {}) as Body, `${where}.inside`));
  } else parts.push(part(el, where));
  if (el.position !== undefined) {
    if (!Number.isInteger(el.position) || Number(el.position) < 0) throw bad(`${where}.position must be 0 or more.`);
    parts.push({ kind: 'nth', index: Number(el.position) });
  }
  return { frames, parts };
}

/** The same the other way round. Null for a chain that this short form cannot say. */
export function clear(chain: LocatorChain): Body | null {
  const text = (key: 'value' | 'name', t: TextMatch | undefined): Body => (t === undefined ? {} : typeof t === 'string' ? { [key]: t } : { [`${key}_pattern`]: t.regex, ...(t.flags?.includes('i') ? { ignore_case: true } : {}) });
  const loose = (p: { exact?: boolean }, t: TextMatch | undefined): Body => (typeof t === 'string' && !p.exact ? { exact: false } : {});
  const one = (p: LocatorPart): Body | null => {
    switch (p.kind) {
      case 'testId': return { by: 'test_id', value: p.value };
      case 'css': return { by: 'css', value: p.selector };
      case 'role': return { by: 'role', role: p.role, ...text('name', p.name), ...loose(p, p.name) };
      case 'label': case 'placeholder': case 'text': case 'title': return { by: p.kind, ...text('value', p.value), ...loose(p, p.value) };
      case 'altText': return { by: 'alt', ...text('value', p.value), ...loose(p, p.value) };
      default: return null;
    }
  };
  const parts = [...chain.parts], last = parts.at(-1), position = last?.kind === 'nth' ? last.index : undefined;
  if (position !== undefined) parts.pop();
  if (position !== undefined && position < 0) return null;
  let out: Body | null = null;
  if (parts.length === 1) out = one(parts[0]);
  else if ((parts.length === 2 || parts.length === 3) && parts[1].kind === 'filter' && typeof parts[1].hasText === 'string') {
    const box = parts[0], inside = parts[2] && one(parts[2]);
    const at = box.kind === 'role' && box.name === undefined ? { role: box.role } : box.kind === 'testId' ? { row_test_id: box.value } : box.kind === 'css' ? { row_css: box.selector } : null;
    if (at && inside !== null) out = { by: 'row', ...at, row_text: parts[1].hasText, ...(inside ? { inside } : {}) };
  }
  return out && { ...out, ...(position !== undefined ? { position } : {}), ...(chain.frames.length ? { frames: chain.frames } : {}) };
}

export interface Ways { descriptor: ElementDescriptor; list: RankedCandidate[] }
/** Every locator that finds exactly this element now, best first. */
export async function waysTo(frame: Frame, tid: number): Promise<Ways> {
  const descriptor = (await frame.evaluate(`(function(){var T=window.__tphub,e=T.getTarget(${Number(tid)});return e&&e.isConnected?T.describe(e,true):null})()`)) as ElementDescriptor | null;
  if (!descriptor) throw new AgentError('PAGE_CHANGED', 'This element is no longer on the page. Call get_screen again.');
  const choice = await chooseLocator(frame, descriptor, {});
  return { descriptor, list: [choice.best, ...choice.alternatives].filter((c) => c.usable && c.kind !== 'coords') };
}
/** Locators without private data, which a test and the AI may use. */
export const open = (list: RankedCandidate[]) => list.filter((c) => mask(JSON.stringify(c.chain)) === JSON.stringify(c.chain));

export interface Found { chain: LocatorChain; frame: Frame; tid: number; /** Locators that did not work, when another one was used. */ fallback?: { wanted: string; why: string; used: string }[] }
/** Tries the locators in order on the page as it is now. */
export async function findOne(page: Page, chains: LocatorChain[]): Promise<Found> {
  const tried: { wanted: string; why: string }[] = [];
  for (const chain of chains) {
    const loc = toLocator(page, chain);
    let count = 0, why = '';
    try { count = await loc.count(); } catch (e) { why = (e as Error).message.split('\n')[0].slice(0, 160); }
    if (count === 1 && (await loc.isVisible().catch(() => false))) {
      const handle = await loc.elementHandle({ timeout: 2000 }), frame = (await handle!.ownerFrame()) ?? page.mainFrame();
      const tid = await handle!.evaluate((el) => (window as unknown as { __tphub: { register(e: unknown): number } }).__tphub.register(el));
      await handle!.dispose();
      const used = renderChain(chain);
      return { chain, frame, tid, ...(tried.length ? { fallback: tried.map((t) => ({ ...t, used })) } : {}) };
    }
    tried.push({ wanted: renderChain(chain), why: why || (count > 1 ? `it finds ${count} elements` : count ? 'the element is not visible' : 'it finds nothing') });
  }
  throw new AgentError('NOT_FOUND', `No locator finds exactly one visible element on this page. ${mask(tried.map((t) => `${t.wanted}: ${t.why}`).join('; '))}. Nothing was done. Call get_screen.`);
}

const SCORE: Record<LocatorPart['kind'], number> = { testId: 95, role: 85, label: 85, placeholder: 75, altText: 70, title: 60, text: 65, css: 35, filter: 0, nth: 0 };
/** A reference for a locator that the AI wrote, also when the page with it is not open now. */
export function targetFrom(chain: LocatorChain, d?: ElementDescriptor | null, score?: number): TargetRef {
  const scoped = chain.parts.find((p) => p.kind === 'filter'), nth = chain.parts.some((p) => p.kind === 'nth'), main = [...chain.parts].reverse().find((p) => p.kind !== 'filter' && p.kind !== 'nth')!;
  const plain = (t: TextMatch | undefined) => (typeof t === 'string' ? t : ''), name = main.kind === 'role' ? plain(main.name) : 'value' in main ? plain(main.value) : '';
  const guess = Math.min(SCORE[main.kind], nth ? 40 : scoped ? 75 : 100);
  return {
    chain, code: renderChain(chain), score: score ?? guess, kind: nth ? 'nth' : scoped ? 'scoped' : (main.kind as TargetRef['kind']), warnings: nth ? ['depends on the order of the elements'] : main.kind === 'css' ? ['depends on the structure of the page'] : [],
    role: d?.role ?? (main.kind === 'role' ? main.role : main.kind === 'label' || main.kind === 'placeholder' ? 'textbox' : null), name: d?.name ?? name, tag: d?.tag ?? '', text: d?.text ?? (main.kind === 'text' ? name : ''), inputType: d?.inputType ?? null,
    label: d?.label ?? (main.kind === 'label' ? name : null), placeholder: d?.placeholder ?? null, testId: d?.testId ?? (main.kind === 'testId' ? main.value : null), nameAttr: d?.nameAttr ?? null,
    anchor: scoped?.kind === 'filter' ? plain(scoped.hasText) || null : null, describe: describeChain(chain),
  };
}
