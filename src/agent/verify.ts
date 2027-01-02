// Decides with fixed rules whether a test proves anything. No AI judges a test here.
// VERIFIED needs all of these: it passes three times in a row from a clean start, it fails when the main expected value
// is changed on purpose, it checks a real result, and there is a picture of the result from every run.
import type { Why } from '../framework/why';
import type { AssertType, Step } from '../types';

export type Verdict = 'VERIFIED' | 'FLAKY' | 'WEAK CHECK' | 'POSSIBLE APP BUG' | 'COULD NOT RUN';
export const RUNS = 3;
export const ASSERTING = new Set<Step['kind']>(['assert', 'waitVisible', 'waitHidden']);

export type Source = 'story' | 'business rules' | 'person' | 'unconfirmed';
/** Who said that this result is right. A check that was picked in the recorder was chosen by the person. */
export const sourceOf = (s: Step): Source => (/^Expected value from (story|business rules|person|unconfirmed)/.exec(s.comment ?? '')?.[1] as Source | undefined) ?? 'person';

/** "real" compares a value or a state. "words" only looks for a text. "weak" only says that something is there. */
export type Grade = 'real' | 'words' | 'weak';
const VALUES: AssertType[] = ['textEquals', 'textContains', 'valueEquals', 'countEquals', 'checked', 'unchecked', 'enabled', 'disabled', 'attributeEquals'];
const last = (s: Step) => [...(s.assertion?.target?.chain.parts ?? [])].reverse().find((p) => p.kind !== 'nth' && p.kind !== 'filter');
export function gradeOf(s: Step): Grade {
  const a = s.assertion, p = last(s);
  if (!a) return 'weak';
  // "The text X has the text X" only says that X is there.
  const same = p?.kind === 'text' && ['textEquals', 'textContains'].includes(a.type);
  if (VALUES.includes(a.type) && !same) return 'real';
  const named = p?.kind === 'text' || p?.kind === 'role' && p.name !== undefined || s.assertion?.target?.chain.parts.some((x) => x.kind === 'filter');
  return (a.type === 'visible' || same) && named || a.type === 'urlMatches' || a.type === 'titleMatches' ? 'words' : 'weak';
}

export interface Main { step: Step; seq: number; grade: Grade; source: Source }
/** The check that carries the test: the last one with a confirmed result, and the strongest kind there is. */
export function mainCheck(steps: Step[]): Main | null {
  const all = steps.flatMap((step, i) => (step.kind === 'assert' && step.assertion ? [{ step, seq: i + 1, grade: gradeOf(step), source: sourceOf(step) }] : []));
  const sure = all.filter((m) => m.source !== 'unconfirmed');
  for (const list of [sure, all]) for (const grade of ['real', 'words', 'weak'] as const) { const m = list.filter((x) => x.grade === grade).at(-1); if (m) return m; }
  return null;
}

const FLIP: Partial<Record<AssertType, AssertType>> = { checked: 'unchecked', unchecked: 'checked', enabled: 'disabled', disabled: 'enabled', visible: 'hidden', hidden: 'visible' };
const WRONG = ' (changed by Vortex)';
/** The same test with the main expected value made wrong. `seq` counts from 1. */
export function spoil(steps: Step[], seq: number): { steps: Step[]; from: string; to: string } {
  const st = structuredClone(steps[seq - 1]), a = st.assertion!;
  let from = String(a.expected ?? a.type), to: string;
  if (a.type === 'countEquals') { a.expected = Number(a.expected) + 1; to = String(a.expected); }
  else if (a.regex && a.expected !== undefined) { to = a.expected = `${a.expected}-changed-by-vortex`; }
  else if (a.expected !== undefined) { to = a.expected = from + WRONG; }
  else { to = FLIP[a.type] ?? 'hidden'; a.type = to as AssertType; }
  if (a.expected === undefined) from = `${from}: ${a.target?.describe ?? 'page'}`;
  return { steps: steps.map((s, i) => (i === seq - 1 ? st : s)), from, to };
}

/** The same test without the last thing it does before the check: a text that is there anyway proves nothing. */
export function withoutLastAction(steps: Step[], seq: number): { steps: Step[]; left_out: number } | null {
  for (let i = seq - 2; i > 0; i--) if (!ASSERTING.has(steps[i].kind) && !['hover', 'scrollIntoView'].includes(steps[i].kind)) return { steps: steps.filter((_, k) => k !== i), left_out: i + 1 };
  return null;
}

export interface Outcome { status: 'passed' | 'failed' | 'error'; summary: string; seconds: number; why: Why | null; pictures: string[]; fallbacks: string[]; folder: string }
export interface OneRun { run: number; status: string; seconds: number; failed_step: string | null; pictures: number; folder: string }
export interface VerifyResult {
  verdict: Verdict;
  reasons: string[];
  main: Main | null;
  runs: OneRun[];
  /** What happened with the value that was made wrong. */
  changed: { from: string; to: string; caught: boolean } | null;
  bug: { step: string | null; expected: string | null; actual: string | null; source: Source; evidence: string[]; pictures: string[] } | null;
  fallbacks: string[];
}
export interface VerifyDeps {
  steps: Step[];
  /** Runs the saved test (null) or a changed copy, each time in a clean browser. */
  run(steps: Step[] | null, what: string): Promise<Outcome>;
  /** False when nobody has ever seen the element that the check looks for. */
  known(s: Step): boolean;
}

/** The same test without the checks that nobody confirmed: the ones that the recorder ticked by itself, and the ones that were copied from the website. `at` finds the old number of a step. */
export function onlyConfirmed(steps: Step[]): { steps: Step[]; at(no: number): number; left_out: number } {
  const kept = steps.flatMap((s, i) => (s.kind === 'assert' && sourceOf(s) === 'unconfirmed' ? [] : [i])), ticked = steps.flatMap((s) => s.suggestions ?? []).filter((x) => x.accepted).length;
  return { steps: kept.map((i) => ({ ...steps[i], suggestions: (steps[i].suggestions ?? []).map((x) => ({ ...x, accepted: false })) })), at: (no) => (kept[no - 1] ?? -1) + 1, left_out: steps.length - kept.length + ticked };
}

/** Step in which a run stopped. Several fields in a row are one line of the test, "2-4. ...": the last one counts. */
export const stepNo = (w: Why | null) => { const m = /^(\d+)(?:-(\d+))?\./.exec(w?.step ?? ''); return m ? Number(m[2] ?? m[1]) : 0; };
/** Reasons that have nothing to do with the website or the test. */
const OUTSIDE = new Set(['setup', 'page-crashed', 'site-unreachable']);

export async function verify(d: VerifyDeps): Promise<VerifyResult> {
  const main = mainCheck(d.steps), runs: OneRun[] = [], fallbacks = new Set<string>();
  const out = (verdict: Verdict, reasons: string[], more: Partial<VerifyResult> = {}): VerifyResult => ({ verdict, reasons, main, runs, changed: null, bug: null, fallbacks: [...fallbacks], ...more });
  /** A test whose checks prove nothing needs one run only, to see whether it works at all. */
  const poor = !main ? 'It has no check of a result.'
    : main.source === 'unconfirmed' ? 'Its expected value is what the website showed. Nobody confirmed that it is right: take it from the story, the business rules or the person.'
    : main.grade === 'weak' ? `Its best check only says that something is ${main.step.assertion!.type}. Check a value: a text, a number, or a state such as checked or disabled.` : null;
  let prev: Outcome | null = null;
  for (let n = 1; n <= (poor ? 1 : RUNS); n++) {
    const r = await d.run(null, `run ${n} of ${poor ? 1 : RUNS}`), before: Outcome | null = prev, w = r.why;
    r.fallbacks.forEach((f) => fallbacks.add(f));
    runs.push({ run: n, status: r.status, seconds: r.seconds, failed_step: w?.step ?? null, pictures: r.pictures.length, folder: r.folder });
    prev = r;
    if (r.status === 'error') return out('COULD NOT RUN', [r.summary]);
    if (before && before.status !== r.status) { const at = w?.step ?? before.why?.step; return out('FLAKY', [`Run ${n - 1} ${before.status} and run ${n} ${r.status}, with the same website and the same steps.${at ? ` It failed at step ${at}` : ''}`]); }
    if (r.status === 'passed') continue;
    if (w && OUTSIDE.has(w.kind)) return out('COULD NOT RUN', [`${w.title}. ${w.hint}`]);
    if (!before) continue; // the same failure must come twice
    if (stepNo(before.why) !== stepNo(w)) return out('FLAKY', [`It failed at different steps: ${before.why?.step ?? 'unknown'} and ${w?.step ?? 'unknown'}.`]);
    const at = d.steps[stepNo(w) - 1], isCheck = at?.kind === 'assert', fault = ['server-error', 'page-missing', 'page-error'].includes(w?.kind ?? '');
    const bug = { step: w?.step ?? null, expected: w?.expected ?? null, actual: w?.actual ?? null, source: isCheck ? sourceOf(at) : 'story' as Source, evidence: w?.site ?? [], pictures: r.pictures };
    if (fault && !isCheck) return out('POSSIBLE APP BUG', [`${w!.title} at step ${w!.step ?? '?'}, twice in a row.`], { bug });
    // A value copied from the website must not hide what the story says: look at the confirmed check itself.
    if (main && main.source !== 'unconfirmed' && at && (isCheck ? sourceOf(at) === 'unconfirmed' : (at.suggestions ?? []).some((x) => x.accepted))) {
      const sure = onlyConfirmed(d.steps), a = await d.run(sure.steps, 'with the confirmed checks only'), no = sure.at(stepNo(a.why)), check = d.steps[no - 1];
      if (a.status === 'passed') return out('WEAK CHECK', [`What the ${main.source} ${main.source === 'business rules' ? 'say' : 'says'} is still true, but a check at step ${w!.step} fails that was copied from the website and that nobody confirmed. Take it out, or ask the person what is right.`]);
      if (a.status === 'failed' && check?.kind === 'assert' && d.known(check)) {
        const b = await d.run(sure.steps, 'with the confirmed checks only, again');
        if (b.status === 'failed' && sure.at(stepNo(b.why)) === no) return out('POSSIBLE APP BUG', [`The website does not show what the ${sourceOf(check)} ${sourceOf(check) === 'business rules' ? 'say' : 'says'}, twice in a row, at step ${no}.`], { bug: { step: b.why?.step ?? null, expected: b.why?.expected ?? String(check.assertion?.expected ?? check.assertion?.type), actual: b.why?.actual ?? 'the element did not appear in this state', source: sourceOf(check), evidence: b.why?.site ?? [], pictures: b.pictures } });
      }
    }
    if (isCheck) {
      if (sourceOf(at) === 'unconfirmed') return out('WEAK CHECK', ['The website now shows something else than before, but nobody confirmed which one is right.']);
      if (!d.known(at)) return out('COULD NOT RUN', [`The check at step ${w!.step} looks for an element that Vortex has never seen on this website. Check its locator first.`]);
      return out('POSSIBLE APP BUG', [`The website does not show what the ${sourceOf(at)} ${sourceOf(at) === 'business rules' ? 'say' : 'says'}, twice in a row, at step ${w!.step}.`], { bug: { ...bug, expected: bug.expected ?? String(at.assertion?.expected ?? at.assertion?.type), actual: bug.actual ?? 'the element did not appear in this state' } });
    }
    return out('COULD NOT RUN', [`${w?.step ? `It stops at step ${w.step}, before its checks: ${w.title}` : `It stops before its checks: ${w?.title ?? r.summary}`}. Look at the page there: the locator is wrong, a step is missing, or the website is broken.`]);
  }
  // It fails in the first run only, and a poor test has just one.
  if (prev?.status === 'failed') return out('COULD NOT RUN', [`It does not pass (step ${prev.why?.step ?? 'unknown'}), and ${poor!.charAt(0).toLowerCase()}${poor!.slice(1)}`]);
  if (poor) return out('WEAK CHECK', [poor]);
  if (runs.some((r) => !r.pictures)) return out('WEAK CHECK', ['There is no picture of the result as proof. The Playwright configuration of this project may switch screenshots off.']);

  // ---- it must be able to fail
  const seq = main!.seq, wrong = spoil(d.steps, seq), caughtAt = (r: Outcome, no: number) => r.status === 'failed' && stepNo(r.why) === no;
  let r = await d.run(wrong.steps, 'with a wrong expected value');
  if (!caughtAt(r, seq) && r.status !== 'passed') r = await d.run(wrong.steps, 'with a wrong expected value, again');
  const changed = { from: wrong.from, to: wrong.to, caught: caughtAt(r, seq) };
  if (r.status === 'passed') return out('WEAK CHECK', [`It still passes when "${wrong.from}" is changed to "${wrong.to}", so the check does not work.`], { changed });
  if (!changed.caught) return out(r.status === 'failed' ? 'FLAKY' : 'COULD NOT RUN', [`With the wrong expected value it did not reach the main check: ${r.why?.step ?? r.summary}.`], { changed });
  if (main!.grade === 'words') {
    const less = withoutLastAction(d.steps, seq);
    if (!less) return out('WEAK CHECK', ['The test does nothing before it looks for the text.'], { changed });
    const alone = await d.run(less.steps, `without step ${less.left_out}`);
    if (alone.status === 'passed') return out('WEAK CHECK', [`This is true also without step ${less.left_out}, so it does not prove that this step worked. Check a value that this step changes.`], { changed });
    if (alone.status === 'error') return out('COULD NOT RUN', [alone.summary], { changed });
  }
  return out('VERIFIED', [`Passed ${RUNS} times in a row, failed when "${wrong.from}" was changed to "${wrong.to}", checks a real result, and has pictures.`], { changed });
}
