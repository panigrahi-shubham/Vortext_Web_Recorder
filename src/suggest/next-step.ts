// Guesses the next step of a recording. Pure: no browser, no files, no network.
//
// Two sources are combined:
//  - what followed the same steps in saved tests, and earlier in this test;
//  - what the page shows: an empty field, the button after a form, an open list, a message.
// The caller must still verify every guess in the live page (see recorder/guess.ts).
import { looksDynamic, stablePart } from '../locators/rank';
import type { Assertion, PageSnapshot, SnapElement, Step, StepPage, TargetRef } from '../types';
import { routePattern } from './suggest';

export interface RawGuess {
  key: string; // same key = same guess
  kind: Step['kind'];
  el?: SnapElement; // the element on the page now
  saved?: Step; // the earlier step this guess repeats
  assertion?: Assertion;
  tick?: { stepId: string; suggestionId: string }; // a check already suggested on the last step
  value?: string; // text to type, key to press or URL to open; a fill without it must be asked for
  values?: string[];
  secret?: boolean;
  reason: string;
  score: number; // 0..1
  /** It may delete, buy or sign out: the user has to click it, one key is not enough. */
  risky: boolean;
}

export interface Flow {
  name: string;
  steps: Step[];
}
interface Token {
  sig: string;
  kind: Step['kind'];
  step: Step;
  assertion?: Assertion;
}
interface TokenFlow {
  all: Token[];
  actions: Token[]; // without checks
  self?: boolean;
}
export interface Model {
  flows: TokenFlow[];
  typed: Map<string, Map<string, number>>; // field -> text -> in how many steps
}

const CHECKS = new Set<Step['kind']>(['assert', 'waitVisible', 'waitHidden']);
/** Steps that can be repeated from a saved one. Uploads and drags need a file or a second element. */
const REPEATABLE = new Set<Step['kind']>(['goto', 'click', 'dblclick', 'rightclick', 'hover', 'fill', 'press', 'select', 'check', 'uncheck', 'scrollIntoView', 'assert', 'waitVisible', 'waitHidden']);
/** Checks whose truth can be read from the page without side effects. */
const PROVABLE = new Set<Assertion['type']>(['visible', 'hidden', 'enabled', 'disabled', 'editable', 'checked', 'unchecked', 'textEquals', 'textContains', 'valueEquals', 'attributeEquals', 'countEquals', 'urlMatches', 'titleMatches']);
const WEIGHT = [0.35, 0.7, 0.85, 0.95]; // by how many previous steps match
const LOWEST = 0.12;

export const DANGER = /\b(delete|remove|pay|buy|purchase|order|log ?out|sign ?out|deactivate|unsubscribe|reset|transfer|withdraw|discard|erase)\b/i;
const NOT_NEXT = /\b(cancel|back|previous|forgot|skip|clear|close|dismiss|no|deny|decline|reject|help|show|hide|resend|register|sign ?up|create account|google|facebook|apple|github|microsoft)\b/i;
const FORWARD = /\b(search|submit|log ?in|sign ?in|continue|next|save|send|done|verify|confirm|apply|add|go|proceed|update|subscribe|find|create)\b/i;
const ANSWER = /^(ok|okay|got it|i understand|(i )?(accept|agree|allow)( (all|cookies|all cookies|and continue|and close))?|continue|yes)$/i;
const TERMS = /\b(agree|terms|accept|consent|policy|conditions)\b/i;
const SEARCH = /\b(search|find|newsletter|subscribe)\b/i;

// ---------------------------------------------------------------- identity

const tidy = (s: string | null | undefined): string => {
  const t = (s ?? '').trim();
  return (looksDynamic(t) ? stablePart(t) : t).toLowerCase();
};
const splitWords = (s: string | null | undefined) => (s ?? '').replace(/([a-z])([A-Z])/g, '$1 $2').replace(/[_-]+/g, ' ');

/** Which element a step is about, the same in every recording even if another locator was chosen. */
export function targetId(t: TargetRef | null | undefined): string {
  if (!t) return '';
  const byPosition = t.kind === 'coords' || t.kind === 'nth' || t.kind === 'css' || t.chain.parts.some((p) => p.kind === 'nth');
  const name = tidy(t.name || t.label || t.placeholder || t.nameAttr || t.text);
  const what = byPosition ? t.code : t.testId ? '#' + t.testId : name ? `${t.role ?? t.tag} ${name}` : t.code;
  return [...t.chain.frames, what, t.anchor ?? ''].join('~');
}
function checkSignature(a: Assertion): string {
  return ['assert', a.type, targetId(a.target), a.attrName ?? '', a.expected ?? ''].join(' ');
}
/** Two steps with the same signature do the same thing to the same element. Typed text is not part of it. */
export function signature(s: Step): string {
  if (s.kind === 'assert') return s.assertion ? checkSignature(s.assertion) : 'assert';
  const how = s.kind === 'press' ? s.value : s.kind === 'goto' ? routePattern(s.value ?? s.page.url) : s.kind === 'select' ? (s.values ?? []).join(',') : (s.modifiers ?? []).join('+');
  return [s.kind, targetId(s.target), how ?? ''].join(' ');
}

/** The steps in order, each followed by the suggested checks that are switched on for it. */
function tokens(steps: Step[], checks: boolean): Token[] {
  const out: Token[] = [];
  for (const step of steps) {
    if (checks || !CHECKS.has(step.kind)) out.push({ sig: signature(step), kind: step.kind, step, assertion: step.assertion });
    if (checks) for (const s of step.suggestions ?? []) if (s.accepted) out.push({ sig: checkSignature(s.assertion), kind: 'assert', step, assertion: s.assertion });
  }
  return out;
}

/** Read saved tests once; use the result for many guesses. */
export function learn(flows: Flow[] = []): Model {
  const typed: Model['typed'] = new Map();
  for (const f of flows) {
    for (const s of f.steps) {
      if (s.kind !== 'fill' || s.secret || !s.value) continue;
      const seen = typed.get(targetId(s.target)) ?? new Map<string, number>();
      seen.set(s.value, (seen.get(s.value) ?? 0) + 1);
      typed.set(targetId(s.target), seen);
    }
  }
  return { typed, flows: flows.map((f) => ({ all: tokens(f.steps, true), actions: tokens(f.steps, false) })) };
}

const sameList = (a: string[] = [], b: string[] = []) => a.join('\n') === b.join('\n');
const nameOf = (el: SnapElement) => el.d.name || el.d.label || el.d.placeholder || el.d.nameAttr || el.d.text;

/** The element of a saved step in this snapshot, or undefined when it is missing or not the only one. */
export function findElement(t: TargetRef | null | undefined, snap: PageSnapshot): SnapElement | undefined {
  if (!t || t.kind === 'coords') return undefined;
  const name = tidy(t.name || t.label || t.placeholder || t.nameAttr || t.text);
  let found = snap.elements.filter((e) => e.d.tag === t.tag && e.d.role === t.role && e.d.testId === t.testId && sameList(e.frames, t.chain.frames) && (!!t.testId || tidy(nameOf(e)) === name));
  if (t.anchor) found = found.filter((e) => e.d.repeat?.anchorText === t.anchor);
  return found.length === 1 ? found[0] : undefined;
}

// ---------------------------------------------------------------- guessing

export interface GuessInput {
  steps: Step[]; // recorded so far
  snap: PageSnapshot; // the page now
  tab?: number;
  model?: Model;
  max?: number;
}

/** The likely next steps, best first. */
export function guessNext({ steps, snap, tab = 0, model = learn(), max = 8 }: GuessInput): RawGuess[] {
  if (!steps.length) return [];
  const last = steps[steps.length - 1];
  const route = routePattern(snap.url);
  const onThisPage = (p: StepPage) => routePattern(p.url) === route;
  // Steps made on this visit to the page, in this tab.
  const here: Step[] = [];
  for (const s of [...steps].reverse()) {
    if (s.kind === 'goto' || s.page.tab !== tab || !onThisPage(s.page)) break;
    here.unshift(s);
  }
  const doneHere = new Set(here.map(signature));
  // Checks made since the last action: asking for them again adds nothing.
  const checked = new Set<string>();
  for (const s of [...steps].reverse()) {
    for (const g of s.suggestions ?? []) if (g.accepted) checked.add(checkSignature(g.assertion));
    if (!CHECKS.has(s.kind)) break;
    checked.add(signature(s));
  }

  // An open dialog covers the page: what is behind it can hardly be the next step.
  const dialog = [...snap.elements].reverse().find((e) => e.volatile === 'dialog' || e.volatile === 'modal');
  const behind = (e?: SnapElement) => !!dialog && !!e && e !== dialog && !e.key.startsWith(dialog.key + '/');

  const out = new Map<string, RawGuess & { best: number }>();
  function put(guess: Omit<RawGuess, 'key' | 'score' | 'risky'>, sig: string, chance: number): void {
    const key = guess.el && guess.kind !== 'assert' ? `${guess.kind} ${guess.el.key} ${guess.kind === 'press' ? guess.value : (guess.values ?? '')}` : sig;
    const score = behind(guess.el) ? chance * 0.2 : chance;
    const old = out.get(key);
    // Two independent signs for the same step make it more likely; keep the reason of the stronger one.
    if (old) {
      if (score > old.best) Object.assign(old, { best: score, reason: guess.reason });
      old.score = 1 - (1 - old.score) * (1 - score);
      return;
    }
    const words = guess.el ? [nameOf(guess.el), guess.el.d.testId, guess.el.d.id] : [guess.saved?.target?.name, guess.saved?.target?.testId];
    out.set(key, { ...guess, key, score, best: score, risky: !CHECKS.has(guess.kind) && guess.kind !== 'fill' && DANGER.test(words.map(splitWords).join(' ')) });
  }

  // ---- what followed the same steps before
  /** Offer an earlier step again, if this page can take it. */
  function repeat(t: Token, chance: number, reason: string): void {
    if (!REPEATABLE.has(t.kind)) return;
    if (t.kind === 'assert') {
      const a = t.assertion;
      if (!a || !PROVABLE.has(a.type) || checked.has(t.sig)) return;
      const offered = CHECKS.has(last.kind) ? undefined : last.suggestions?.find((s) => !s.accepted && checkSignature(s.assertion) === t.sig);
      return put({ kind: 'assert', saved: t.step, assertion: a, el: findElement(a.target, snap), tick: offered && { stepId: last.id, suggestionId: offered.id }, reason }, t.sig, chance);
    }
    if (CHECKS.has(t.kind)) return checked.has(t.sig) ? undefined : put({ kind: t.kind, saved: t.step, el: findElement(t.step.target, snap), reason }, t.sig, chance);
    const s = t.step;
    if (s.kind === 'goto') return routePattern(s.value ?? s.page.url) === route ? undefined : put({ kind: 'goto', saved: s, value: s.value, reason }, t.sig, chance);
    if (s.target?.kind === 'coords' || (s.clickStyle === 'coords' && s.coords)) return; // a point means nothing on a changed page
    if (!s.target && s.kind !== 'press') return;
    if ((s.kind === 'fill' || s.kind === 'select') && last.kind === s.kind && targetId(last.target) === targetId(s.target)) return;
    const el = findElement(s.target, snap);
    if (el?.d.disabled && s.kind !== 'hover') return;
    if (el && ((s.kind === 'check' && el.d.checked) || (s.kind === 'uncheck' && el.d.checked === false))) return;
    if (el && s.kind === 'select' && el.value !== null && sameList([el.value], s.values)) return;
    if (s.kind === 'fill') return put({ kind: 'fill', saved: s, el, value: textFor(s), secret: s.secret, reason }, t.sig, chance);
    put({ kind: s.kind, saved: s, el, value: s.value, values: s.values, reason }, t.sig, chance);
  }
  /** What was typed into this field most often. Secrets are never offered. */
  function textFor(s: Step): string | undefined {
    if (s.secret) return undefined;
    const seen = model.typed.get(targetId(s.target));
    return seen ? [...seen].sort((a, b) => b[1] - a[1])[0][0] : s.value || undefined;
  }

  const own: TokenFlow = { self: true, all: tokens(steps, true), actions: tokens(steps, false) };
  const found = new Map<string, { t: Token; score: number; reason: string }>();
  for (const view of ['all', 'actions'] as const) {
    const context = own[view].map((t) => t.sig);
    for (let m = Math.min(3, context.length); m >= 1; m--) {
      const wanted = context.slice(-m);
      const next = new Map<string, { t: Token; weight: number; tests: Set<TokenFlow> }>();
      let total = 0;
      let savedTotal = 0;
      for (const f of [...model.flows, own]) {
        const seq = f[view];
        const after: Token[] = [];
        for (let i = m; i < seq.length; i++) if (wanted.every((sig, k) => seq[i - m + k].sig === sig)) after.push(seq[i]);
        if (!after.length) continue;
        const weight = f.self ? 0.7 : 1;
        total += weight;
        if (!f.self) savedTotal++;
        for (const t of after) {
          const e = next.get(t.sig) ?? { t, weight: 0, tests: new Set<TokenFlow>() };
          e.weight += weight / after.length;
          e.tests.add(f);
          next.set(t.sig, e);
        }
      }
      for (const [sig, e] of next) {
        const score = WEIGHT[m] * (e.weight / total) * (total / (total + 0.4)) * (view === 'all' ? 1 : 0.95);
        if (score <= (found.get(sig)?.score ?? 0)) continue;
        const saved = [...e.tests].filter((f) => !f.self).length;
        found.set(sig, { t: e.t, score, reason: saved ? `Came next in ${saved} of ${savedTotal} saved test${savedTotal === 1 ? '' : 's'}` : 'You did this earlier in this test' });
      }
    }
  }
  // Nothing matched the steps: what other tests do on this very page.
  const used = new Map<string, { t: Token; tests: number }>();
  for (const f of model.flows) {
    const inTest = new Map<string, Token>();
    for (const t of f.actions) if (t.kind !== 'goto' && onThisPage(t.step.page) && !doneHere.has(t.sig)) inTest.set(t.sig, t);
    for (const [sig, t] of inTest) used.set(sig, { t, tests: (used.get(sig)?.tests ?? 0) + 1 });
  }
  const most = Math.max(1, ...[...used.values()].map((e) => e.tests));
  for (const [sig, e] of used) {
    if (!found.has(sig)) found.set(sig, { t: e.t, score: WEIGHT[0] * (e.tests / most), reason: `Used on this page in ${e.tests} saved test${e.tests === 1 ? '' : 's'}` });
  }
  for (const { t, score, reason } of found.values()) repeat(t, score, reason);

  // ---- what the page shows
  const at = new Map(snap.elements.map((e, i) => [e, i] as const));
  const see = (el: SnapElement, kind: Step['kind'], chance: number, reason: string, extra: Partial<RawGuess> = {}) => put({ kind, el, reason, ...extra }, `${kind} ${el.key}`, chance);
  const label = (e: SnapElement) => [nameOf(e), e.d.testId, e.d.id].map(splitWords).join(' ');
  const isButton = (e: SnapElement) => !e.d.disabled && (e.d.role === 'button' || e.d.tag === 'button' || e.d.inputType === 'submit');
  const isField = (e: SnapElement) => e.d.editable && !e.d.disabled && (e.d.tag === 'input' || e.d.tag === 'textarea');
  const isSecret = (e: SnapElement) => isField(e) && e.value === null; // the page never reports the value of a secret field
  const buttons = snap.elements.filter(isButton);

  const spinner = snap.elements.find((e) => e.volatile === 'spinner');
  if (spinner && !CHECKS.has(last.kind)) see(spinner, 'waitHidden', 0.6, 'The page is still loading');

  const answer = buttons.find((e) => ANSWER.test(nameOf(e).trim()) && (!dialog || !behind(e)) && !DANGER.test(label(e)));
  if (answer && (dialog || /accept|agree|allow|got it|cookie/i.test(nameOf(answer)))) {
    const warned = dialog && snap.elements.some((e) => e.key.startsWith(dialog.key + '/') && DANGER.test(e.d.text)); // "Delete this item?" OK
    if (!warned && !(dialog && DANGER.test(dialog.d.text))) see(answer, 'click', 0.6, 'Answers the message on the page');
  }

  // Fields filled since the last click or key: that is the form being worked on.
  const run: Step[] = [];
  for (const s of [...here].reverse()) {
    if (['click', 'dblclick', 'press'].includes(s.kind)) break;
    run.unshift(s);
  }
  const filled = (list: Step[]) => new Set(list.filter((s) => s.kind === 'fill' || s.kind === 'pasteText').map((s) => findElement(s.target, snap)));
  const typedNow = filled(run);
  const typedHere = filled(here);
  const lastFill = [...run].reverse().find((s) => s.kind === 'fill');
  const from = findElement(lastFill?.target, snap);
  const later = (e: SnapElement) => !from || at.get(e)! > at.get(from)!;
  const sameForm = (e: SnapElement) => !from || (e.form ?? null) === (from.form ?? null);
  const fields = snap.elements.filter((e) => isField(e) && !behind(e) && !typedNow.has(e) && (isSecret(e) ? !typedHere.has(e) : e.value === ''));
  const nextField = from ? fields.find((e) => later(e) && sameForm(e)) : fields.find((e) => e.key === snap.focusedKey) ?? fields.find((e) => !SEARCH.test(label(e))) ?? fields[0];
  if (nextField) {
    const partOfForm = fields.filter((e) => e.form && e.form === nextField.form).length > 1;
    const chance = from ? 0.6 : SEARCH.test(label(nextField)) ? 0.2 : partOfForm || nextField.key === snap.focusedKey ? 0.4 : 0.25;
    see(nextField, 'fill', chance, from ? 'The next empty field' : 'An empty field on this page', { secret: isSecret(nextField) });
  }
  if (from) {
    // A list opened while typing: pick the entry that holds the typed text.
    const typed = lastFill!.secret ? '' : (lastFill!.value ?? '').trim().toLowerCase();
    const option = typed ? snap.elements.find((e) => e.d.role === 'option' && !e.d.disabled && e.d.tag !== 'option' && nameOf(e).toLowerCase().includes(typed)) : undefined;
    if (option) see(option, 'click', 0.65, 'Fits what you typed');

    const terms = snap.elements.find((e) => e.d.checked === false && !e.d.disabled && later(e) && sameForm(e) && TERMS.test(label(e)));
    if (terms && !nextField) see(terms, 'check', 0.62, 'Usually needed before the form is sent');

    const forward = buttons.filter((e) => (sameForm(e) || !e.form) && later(e) && !behind(e) && !DANGER.test(label(e)) && !NOT_NEXT.test(label(e)));
    const send = forward.find((e) => e.submit && from.form && e.form === from.form) ?? forward.find((e) => FORWARD.test(label(e)));
    const waiting = nextField ? 0.32 : terms ? 0.15 : 0;
    if (send) see(send, 'click', 0.64 - waiting, 'The button after the field');
    else if (!nextField && SEARCH.test(label(from))) see(from, 'press', 0.45, 'Starts the search', { value: 'Enter' });
  }

  return [...out.values()]
    .filter((g) => g.score >= LOWEST)
    .sort((a, b) => b.score - a.score)
    .slice(0, max)
    .map(({ best: _best, ...g }) => ({ ...g, score: Math.round(g.score * 100) / 100 }));
}
