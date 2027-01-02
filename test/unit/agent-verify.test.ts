// verify_test, the strict proof that a test is worth something. The runs are played; the rules are real.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { gradeOf, mainCheck, spoil, verify, withoutLastAction, type VerifyResult } from '../../src/agent/verify';
import type { Step } from '../../src/types';

const base = { id: 's', ts: 0, page: { tab: 0, url: 'http://a.test/' }, suggestions: [], warnings: [] };
const open = { ...base, kind: 'goto', value: 'http://a.test/' } as unknown as Step, click = { ...base, kind: 'click', target: { kind: 'role', score: 90, chain: { frames: [], parts: [{ kind: 'role', role: 'button', name: 'Save' }] } } } as unknown as Step;
const check = (type: string, expected?: unknown, part: object = { kind: 'testId', value: 'total' }, from = 'story') => ({ ...base, kind: 'assert', assertion: { type, ...(expected !== undefined ? { expected } : {}), target: { kind: 'x', score: 90, describe: 'total', chain: { frames: [], parts: [part] } } }, comment: `Expected value from ${from}` }) as unknown as Step;
type Say = { status?: 'passed' | 'failed' | 'error'; step?: string; kind?: string; expected?: string; actual?: string; pictures?: number };
const outcome = (s: Say) => ({ status: s.status ?? 'passed', summary: 'x', seconds: 1, pictures: Array(s.pictures ?? 1).fill('a.png'), fallbacks: [], folder: '/run', why: s.status === 'failed' ? { kind: s.kind ?? 'wrong-value', title: 'T', hint: 'H', step: s.step ?? null, expected: s.expected, actual: s.actual, site: [] } : null }) as any;
const AT = '3. check';
async function of(steps: Step[], same: Say[], other: (what: string, steps: Step[]) => Say = () => ({ status: 'failed', step: AT }), known = true): Promise<VerifyResult & { asked: string[] }> {
  const asked: string[] = [];
  let i = 0;
  const r = await verify({ steps, known: () => known, run: async (copy, what) => { asked.push(what); return outcome(copy ? other(what, copy) : same[Math.min(i++, same.length - 1)]); } });
  return { ...r, asked };
}
const good = [open, click, check('textEquals', '$25')];

test('verified: three passes, the wrong value is caught, a real check, and pictures', async () => {
  const r = await of(good, [{}], (_w, steps) => { assert.equal(steps[2].assertion!.expected, '$25 (changed by Vortex)'); return { status: 'failed', step: AT }; });
  assert.equal(r.verdict, 'VERIFIED');
  assert.deepEqual(r.asked, ['run 1 of 3', 'run 2 of 3', 'run 3 of 3', 'with a wrong expected value']);
  assert.equal(good[2].assertion!.expected, '$25', 'the saved steps are not touched');
});

test('flaky: one failure in three, or another step each time', async () => {
  assert.equal((await of(good, [{}, {}, { status: 'failed', step: '2. click' }])).verdict, 'FLAKY');
  assert.equal((await of(good, [{ status: 'failed', step: AT }, {}])).verdict, 'FLAKY');
  assert.equal((await of(good, [{ status: 'failed', step: '2. click' }, { status: 'failed', step: AT }])).verdict, 'FLAKY');
  assert.equal((await of(good, [{}], () => ({ status: 'failed', step: '2. click' }))).verdict, 'FLAKY');
});

test('weak check: nothing checked, only "visible", an unconfirmed value, no picture, or a check that cannot fail', async () => {
  assert.equal((await of([open, click], [{}])).verdict, 'WEAK CHECK');
  const visible = await of([open, click, check('visible')], [{}]);
  assert.deepEqual([visible.verdict, visible.asked.length], ['WEAK CHECK', 1]);
  assert.match((await of([open, click, check('textEquals', '$25', undefined, 'unconfirmed')], [{}])).reasons[0], /what the website showed/);
  assert.match((await of(good, [{ pictures: 0 }])).reasons[0], /no picture/);
  assert.match((await of(good, [{}], () => ({}))).reasons[0], /still passes/);
});

test('a text that is there anyway proves nothing', async () => {
  const words = [open, click, check('visible', undefined, { kind: 'text', value: 'Saved' })];
  assert.equal((await of(words, [{}], (what) => (what.startsWith('without') ? {} : { status: 'failed', step: AT }))).verdict, 'WEAK CHECK');
  assert.equal((await of(words, [{}], (what) => ({ status: 'failed', step: what.startsWith('without') ? '2. check' : AT }))).verdict, 'VERIFIED');
  assert.equal(withoutLastAction([open, check('textEquals', 'a')], 2), null);
});

test('possible app bug: a confirmed result is missing twice, or the website breaks; never for an unconfirmed one', async () => {
  const no: Say = { status: 'failed', step: AT, expected: '$25', actual: '$99' }, bug = await of(good, [no]);
  assert.equal(bug.verdict, 'POSSIBLE APP BUG');
  assert.deepEqual([bug.bug!.expected, bug.bug!.actual, bug.bug!.source, bug.asked.length], ['$25', '$99', 'story', 2]);
  assert.equal((await of(good, [{ status: 'failed', step: '2. click', kind: 'server-error' }])).verdict, 'POSSIBLE APP BUG');
  assert.equal((await of(good, [no], undefined, false)).verdict, 'COULD NOT RUN', 'nobody has ever seen this element');
});

test('a value copied from the website does not hide what the story says', async () => {
  const no: Say = { status: 'failed', step: '2. click', expected: '1', actual: '2' }, ticked = { ...click, suggestions: [{ id: 'a', accepted: true }] } as unknown as Step;
  const recorded = [open, ticked, check('textEquals', '1')], copies: Step[][] = [];
  const bug = await of(recorded, [no], (_w, steps) => { copies.push(steps); return { status: 'failed', step: AT, expected: '1', actual: '2' }; });
  assert.deepEqual([bug.verdict, bug.bug!.expected, bug.bug!.actual, bug.bug!.source, bug.asked.length], ['POSSIBLE APP BUG', '1', '2', 'story', 4]);
  assert.match(bug.reasons[0], /the story says, twice in a row, at step 3/);
  assert.ok(copies.every((c) => c.length === 3 && c.every((s) => s.suggestions.every((x) => !x.accepted))));
  assert.equal(ticked.suggestions[0].accepted, true, 'the saved steps are not touched');
  assert.equal((await of(recorded, [no], () => ({}))).verdict, 'WEAK CHECK', 'the story is still true: only the copied value changed');
  assert.equal((await of(recorded, [no], () => ({ status: 'failed', step: '2. click' }))).verdict, 'COULD NOT RUN');
  assert.equal((await of(recorded, [no], undefined, false)).verdict, 'COULD NOT RUN', 'nobody has ever seen this element');

  const two = [open, click, check('textEquals', 'x', undefined, 'unconfirmed'), check('textEquals', '$25')], at3: Say = { status: 'failed', step: AT, expected: 'x', actual: 'y' };
  assert.equal((await of(two, [at3], () => ({}))).verdict, 'WEAK CHECK');
  const second = await of(two, [at3], (_w, steps) => { assert.equal(steps.length, 3); return { status: 'failed', step: AT, expected: '$25', actual: '$99' }; });
  assert.equal(second.verdict, 'POSSIBLE APP BUG');
  assert.match(second.reasons[0], /at step 4/, 'the number of the step in the saved test');
});

test('could not run: the way to the check is broken, or the website is not there', async () => {
  assert.equal((await of(good, [{ status: 'failed', step: '2. click', kind: 'not-found' }])).verdict, 'COULD NOT RUN');
  const gone = await of(good, [{ status: 'failed', step: '1. open', kind: 'site-unreachable' }]);
  assert.deepEqual([gone.verdict, gone.asked.length], ['COULD NOT RUN', 1]);
  assert.equal((await of(good, [{ status: 'error' }])).verdict, 'COULD NOT RUN');
});

test('the main check is the last strong and confirmed one, and every kind can be made wrong', () => {
  assert.equal(mainCheck([check('textEquals', 'a'), check('countEquals', 3), check('visible'), check('textEquals', 'b', undefined, 'unconfirmed')])!.seq, 2);
  assert.deepEqual(['textEquals', 'countEquals', 'checked', 'visible', 'hidden'].map((t) => gradeOf(check(t, t === 'countEquals' ? 2 : 'a'))), ['real', 'real', 'real', 'weak', 'weak']);
  assert.equal(gradeOf(check('textEquals', 'Paid', { kind: 'text', value: 'Paid' })), 'words');
  assert.equal(spoil([check('countEquals', 3)], 1).to, '4');
  assert.equal(spoil([check('disabled')], 1).to, 'enabled');
});
