// Turns steps and checks that the connected AI wrote into recorder steps, so that they go through the same generator and
// the same risk rules as a flow that a person recorded.
import type { AssertType, Assertion, LocatorChain, Step, TargetRef } from '../types';
import { AgentError, bad } from './errors';
import { chainFrom, targetFrom } from './locators';
import type { Rule } from './memory';
import { hasMask } from './privacy';

type Body = Record<string, unknown>;
export const DO = ['click', 'double_click', 'right_click', 'hover', 'type', 'select', 'check', 'uncheck', 'press', 'scroll_to', 'wait_for', 'wait_until_gone', 'open_page'] as const;
const KIND: Record<Exclude<(typeof DO)[number], 'open_page'>, Step['kind']> = { click: 'click', double_click: 'dblclick', right_click: 'rightclick', hover: 'hover', type: 'fill', select: 'select', check: 'check', uncheck: 'uncheck', press: 'press', scroll_to: 'scrollIntoView', wait_for: 'waitVisible', wait_until_gone: 'waitHidden' };
export const CHECKS = ['visible', 'hidden', 'enabled', 'disabled', 'text', 'contains', 'value', 'checked', 'unchecked', 'count', 'url_contains', 'title'] as const;
const TYPE: Record<(typeof CHECKS)[number], AssertType> = { visible: 'visible', hidden: 'hidden', enabled: 'enabled', disabled: 'disabled', text: 'textEquals', contains: 'textContains', value: 'valueEquals', checked: 'checked', unchecked: 'unchecked', count: 'countEquals', url_contains: 'urlMatches', title: 'titleMatches' };
export const SOURCES = ['story', 'business_rules', 'person', 'unconfirmed'] as const;
export const SECRET_NAME = /^(?:TEST|VORTEX_SECRET)_[A-Z0-9_]+$/;

/** What this session has seen behind a test id: its words decide whether a click on it is risky. */
export type SeenIds = Map<string, string>;

const page = (url: string): Step['page'] => ({ url, title: '', heading: null, tab: 0 });
const base = (i: number, kind: Step['kind'], target: TargetRef | null, url: string): Step => ({ id: `step-${i}`, kind, target, page: page(url), preAssert: !!target && !['waitVisible', 'waitHidden', 'assert'].includes(kind), clickStyle: 'locator', suggestions: [], warnings: [], createdAt: Date.now() });
const testIds = (c: LocatorChain) => c.parts.flatMap((p) => (p.kind === 'testId' ? [p.value] : []));

export interface StepContext { startUrl: string; mayOpen(url: string): boolean; seen: SeenIds }

export function stepsFrom(raw: unknown, o: StepContext): Step[] {
  if (!Array.isArray(raw) || !raw.length || raw.length > 200) throw bad('steps must hold 1 to 200 steps.');
  const out: Step[] = [{ ...base(1, 'goto', null, o.startUrl), value: o.startUrl }];
  raw.forEach((r: Body, i) => {
    const where = `steps[${i}]`, kind = String(r?.do) as (typeof DO)[number];
    if (!DO.includes(kind)) throw bad(`${where}.do must be one of: ${DO.join(', ')}.`);
    if (kind === 'open_page') {
      let url: string;
      try { url = new URL(String(r.url), o.startUrl).href; } catch { throw bad(`${where}.url is not an address.`); }
      if (!o.mayOpen(url)) throw bad(`${where}.url belongs to another website than the one under test.`);
      if (i === 0) Object.assign(out[0], { value: url, page: page(url) }); else out.push({ ...base(out.length + 1, 'goto', null, url), value: url });
      return;
    }
    const act = ['click', 'double_click', 'right_click', 'check', 'uncheck'].includes(kind);
    if (kind === 'press' && r.element === undefined) { out.push({ ...base(out.length + 1, 'press', null, o.startUrl), value: key(r.key, where) }); return; }
    const chain = chainFrom(r.element, `${where}.element`), fallback = r.fallback === undefined ? null : chainFrom(r.fallback, `${where}.fallback`), ids = [chain, fallback].flatMap((c) => (c ? testIds(c) : []));
    const unseen = act ? ids.find((id) => !o.seen.has(id)) : undefined;
    if (unseen) throw new AgentError('NOT_SEEN', `${where}: Vortex has not seen an element with the test id "${unseen}" in this session, so it cannot tell what a click on it does. Open the page with it once (get_screen), or use its role and name.`);
    const target = targetFrom(chain), step = base(out.length + 1, KIND[kind], target, o.startUrl);
    if (ids.length) target.text = ids.map((id) => o.seen.get(id) ?? '').join(' ').trim().slice(0, 200);
    if (fallback) step.fallback = { chain: fallback };
    if (kind === 'press') step.value = key(r.key, where);
    if (kind === 'select') step.values = (Array.isArray(r.options) ? r.options : [r.option]).map((v) => { if (typeof v !== 'string' || !v) throw bad(`${where} needs option: the text of the entry to choose.`); return v; });
    if (kind === 'type') {
      if (r.secret === true) { step.secret = true; step.value = ''; }
      else {
        if (typeof r.text !== 'string' || r.text.length > 2000) throw bad(`${where} needs text, or secret: true for a password.`);
        if (hasMask(r.text)) throw bad(`${where}.text is a value that Vortex has hidden.`);
        step.value = r.text;
      }
    }
    if (r.only_if_shown === true && act) { step.optional = true; delete step.fallback; }
    if (r.dialog !== undefined) {
      if (r.dialog !== 'accept' && r.dialog !== 'dismiss') throw bad(`${where}.dialog must be accept or dismiss.`);
      step.dialog = { type: 'confirm', message: typeof r.dialog_text === 'string' ? r.dialog_text.slice(0, 200) : '', action: r.dialog };
    }
    out.push(step);
  });
  return out;
}
function key(v: unknown, where: string): string {
  if (typeof v !== 'string' || !/^(?:(?:Control|Shift|Alt|Meta|ControlOrMeta)\+)*(?:[A-Za-z0-9]|[A-Z][A-Za-z]+\d{0,2})$/.test(v)) throw bad(`${where}.key must be a key such as Enter, Escape, Tab or ArrowDown.`);
  return v;
}

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&');

/** One check, with a note that says where its expected result comes from. */
export function checkFrom(raw: unknown, i: number, count: number, rules: () => Rule[]): { after: number; step: Step } {
  const c = (raw ?? {}) as Body, where = `checks[${i}]`, after = c.after_step === undefined ? count : Number(c.after_step);
  if (!Number.isInteger(after) || after < 1 || after > count) throw bad(`${where}.after_step must be 1 to ${count}. Step 1 opens the page.`);
  const kind = c.kind as (typeof CHECKS)[number];
  if (!CHECKS.includes(kind)) throw bad(`${where}.kind must be one of: ${CHECKS.join(', ')}.`);
  const whole = kind === 'url_contains' || kind === 'title', needs = whole || ['text', 'contains', 'value', 'count'].includes(kind);
  const target = whole ? null : targetFrom(chainFrom(c.element, `${where}.element`));
  if (needs && (c.expected === undefined || c.expected === '')) throw bad(`${where} needs expected.`);
  if (kind === 'count' && (!Number.isInteger(c.expected) || Number(c.expected) < 0)) throw bad(`${where}.expected must be a whole number.`);
  if (hasMask(String(c.expected ?? ''))) throw bad(`${where} uses a value that Vortex has hidden. Check something else, or ask the person to add this check in the recorder.`);
  if (!SOURCES.includes(c.expected_from as 'story')) throw bad(`${where}.expected_from must say where the expected result comes from: ${SOURCES.join(', ')}.`);
  let note = typeof c.note === 'string' ? c.note.replace(/\s+/g, ' ').trim().slice(0, 300) : '';
  if (c.expected_from === 'business_rules') {
    const rule = rules().find((x) => x.id === c.rule);
    if (!rule) throw new AgentError('NO_RULE', `${where}: business_rules needs "rule", the id of a rule that the person approved. read_memory shows them, and "remember" asks the person for a new one. When the person told you the result directly, use "person".`);
    note = `[${rule.id}] ${rule.text}${note ? ` (${note})` : ''}`.slice(0, 500);
  }
  const assertion: Assertion = { type: TYPE[kind], target, ...(needs ? { expected: kind === 'count' ? Number(c.expected) : kind === 'url_contains' ? escape(String(c.expected)) : String(c.expected) } : {}), ...(kind === 'url_contains' ? { regex: true } : {}) };
  const step = { ...base(0, 'assert', target, ''), assertion, comment: `Expected value from ${String(c.expected_from).replace('_', ' ')}${note ? `: ${note}` : ''}` };
  return { after, step };
}

/** Steps that may hit the wrong thing, in words. */
export function weakSteps(steps: Step[]) {
  return steps.flatMap((s, i) => {
    if (!s.target || s.kind === 'assert' || s.target.score >= 60) return [];
    return [{ step: i + 1, confidence: s.target.score, why: s.target.warnings[0] ?? 'the locator is not very stable', ...(s.fallback ? {} : { no_fallback: true }) }];
  });
}
