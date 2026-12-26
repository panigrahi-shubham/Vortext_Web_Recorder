import assert from 'node:assert/strict';
import { it } from 'node:test';
import { generate } from '../../src/codegen';
import { stepLabels } from '../../src/codegen/model';
import { reviewSteps } from '../../src/suggest/review';
import type { Step, TargetRef } from '../../src/types';

const URL = 'https://shop.test/';
let n = 0;
function step(kind: Step['kind'], name: string | null, more: Partial<Step> = {}, target: Partial<TargetRef> = {}): Step {
  const t = name === null ? null : ({ chain: { frames: [], parts: [{ kind: 'role', role: 'button', name }] }, code: `page.getByRole('button', { name: '${name}' })`, score: 90, kind: 'role', warnings: [], role: 'button', name, tag: 'button', text: name, inputType: null, label: null, placeholder: null, testId: null, nameAttr: null, anchor: null, describe: `button "${name}"`, ...target } as TargetRef);
  return { id: `step-${++n}`, kind, target: t, page: { url: URL, title: '', heading: null, tab: 0 }, preAssert: false, clickStyle: 'locator', suggestions: [], warnings: [], createdAt: 0, ...more };
}
const open = () => step('goto', null, { value: URL });
const check = () => step('assert', 'Paid', { assertion: { type: 'visible', target: null } });
const codes = (steps: Step[]) => reviewSteps(steps).map((i) => i.code);

it('says when a test checks nothing, or nothing after the last step', () => {
  assert.deepEqual(codes([open()]), []);
  assert.deepEqual(codes([open(), step('click', 'Pay')]), ['NO_CHECKS']);
  assert.deepEqual(codes([open(), check(), step('click', 'Pay')]), ['END_UNCHECKED']);
  assert.deepEqual(codes([open(), step('click', 'Pay'), check()]), []);
  const ticked = step('click', 'Pay', { suggestions: [{ id: 'a', label: 'Paid', accepted: true } as Step['suggestions'][number]] });
  assert.deepEqual(codes([open(), ticked]), []);
});

it('offers Skip if not shown for typical popup buttons only', () => {
  const found = (name: string, more: Partial<Step> = {}) => codes([open(), step('click', name, more), check()]).includes('POPUP');
  for (const name of ['Accept all', 'Accept cookies', 'Allow all cookies', 'Reject all', 'Got it!', 'No, thanks', 'No thanks', 'Not now', 'Maybe later', 'Accept only necessary']) assert.ok(found(name), name);
  for (const name of ['Close', 'Accept', 'Accept order', 'Allow', 'Skip', 'Pay now', 'Not now available', 'Delete all']) assert.ok(!found(name), name);
  assert.ok(!found('Got it', { optional: true }), 'already done');
  assert.ok(!found('Got it', { download: { suggestedFilename: 'a.pdf' } }), 'cannot be skipped');
});

it('points at weak locators, points on the page and unknown passwords, in step order', () => {
  const steps = [open(), step('click', 'A', {}, { score: 30 }), step('click', 'B', { clickStyle: 'coords', coords: { x: 1, y: 1, vw: 9, vh: 9 } }, { score: 30 }), step('fill', 'Password'), check()];
  const issues = reviewSteps(steps, [{ name: 'TEST_PASSWORD', stepId: steps[3].id }]);
  assert.deepEqual(issues.map((i) => [i.code, i.stepId]), [['WEAK_LOCATOR', steps[1].id], ['POINT_ONLY', steps[2].id], ['SECRET', steps[3].id]]);
  assert.match(issues[2].message, /TEST_PASSWORD/);
});

it('step labels are the numbered comments of the test, also when fields are grouped', () => {
  const field = (name: string) => step('fill', name, { value: 'x' }, { role: 'textbox', describe: `textbox "${name}"` });
  const steps = [open(), field('Name'), field('City'), step('click', 'Save'), check()];
  const labels = stepLabels(steps, {});
  for (const style of ['flat', 'pom'] as const) {
    const spec = generate(steps, { style, flowName: 'labels', viewport: { width: 800, height: 600 }, keepSecrets: false }).files[0].content;
    assert.deepEqual([...spec.matchAll(/^\s*\/\/ (\d+(?:-\d+)?\. .+)$/gm)].map((m) => m[1]), labels.map((l) => l.label));
  }
  assert.deepEqual(labels.map((l) => l.ids.length), [1, 3, 1]);
  assert.deepEqual(labels.flatMap((l) => l.ids), steps.map((s) => s.id));
});
