// Fixed rules behind the tools for a connected AI: steps and checks that an AI writes, memory, gaps, page faults, comparison.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { compare, itemsOf, type SavedScreen } from '../../src/agent/compare';
import { jumps } from '../../src/agent/frames';
import { checkPage } from '../../src/agent/layout';
import { createMemory, screenName, screenSeen, siteOf } from '../../src/agent/memory';
import { maskNodes } from '../../src/agent/privacy';
import { checkFrom, stepsFrom } from '../../src/agent/steps';
import { suggest } from '../../src/agent/suggest';
import { generate } from '../../src/codegen';
import { nodesOf, pageOf, type Spec } from '../support/nodes';

const URL0 = 'http://shop.test/', ctx = (seen: [string, string][] = []) => ({ startUrl: URL0, mayOpen: (u: string) => u.startsWith(URL0), seen: new Map(seen) });
const button = (name: string) => ({ by: 'role', role: 'button', name }), options = { flowName: 'T', viewport: { width: 1280, height: 800 }, style: 'flat' as const, keepSecrets: false, testIdAttr: 'data-testid' };
const codeOf = (f: () => unknown) => { try { f(); return 'no error'; } catch (e) { return (e as { code: string }).code; } };

test('steps from an AI: always begin with a page, stay on the website, and name what they click', () => {
  const s = stepsFrom([{ do: 'type', element: { by: 'label', value: 'Name' }, text: 'Asha' }, { do: 'type', element: { by: 'label', value: 'Password' }, secret: true }, { do: 'click', element: button('Save'), fallback: { by: 'test_id', value: 'save' } }], ctx([['save', 'Save']]));
  assert.deepEqual(s.map((x) => x.kind), ['goto', 'fill', 'fill', 'click']);
  assert.ok(s[2].secret && s[2].value === '' && s[3].fallback);
  assert.equal(codeOf(() => stepsFrom([{ do: 'open_page', url: 'https://else.test/' }], ctx())), 'BAD_INPUT');
  assert.equal(codeOf(() => stepsFrom([{ do: 'click', element: { by: 'test_id', value: 'x' } }], ctx())), 'NOT_SEEN', 'nobody can tell what this click does');
  assert.equal(codeOf(() => stepsFrom([{ do: 'type', element: { by: 'label', value: 'Phone' }, text: '[phone]' }], ctx())), 'BAD_INPUT');
  assert.equal(codeOf(() => stepsFrom([{ do: 'eval', text: '1' }], ctx())), 'BAD_INPUT');
});

test('a check says where its expected result comes from, and a rule must exist', () => {
  const rules = [{ id: 'rule-1a2b3c4d', text: 'The total is the sum.', screen: null, added: '' }], el = { by: 'test_id', value: 'total' };
  const c = checkFrom({ kind: 'text', element: el, expected: '$5', expected_from: 'business_rules', rule: 'rule-1a2b3c4d' }, 0, 3, () => rules);
  assert.equal(c.after, 3);
  assert.match(c.step.comment!, /business rules: \[rule-1a2b3c4d\] The total is the sum/);
  assert.equal(codeOf(() => checkFrom({ kind: 'text', element: el, expected: '$5', expected_from: 'business_rules', rule: 'rule-x' }, 0, 3, () => rules)), 'NO_RULE');
  assert.equal(codeOf(() => checkFrom({ kind: 'text', element: el, expected: '$5' }, 0, 3, () => rules)), 'BAD_INPUT');
  assert.equal(codeOf(() => checkFrom({ kind: 'text', element: el, expected: '[code]', expected_from: 'story' }, 0, 3, () => rules)), 'BAD_INPUT');
});

test('a test with a second locator reports it; a test without one is written as before', () => {
  const raw = [{ do: 'click', element: button('Save') }], plain = generate(stepsFrom(raw, ctx()), options), two = generate(stepsFrom([{ ...raw[0], fallback: button('Save it') }], ctx()), options);
  assert.ok(!plain.files.some((f) => /fallback/i.test(f.path + f.content)));
  assert.ok(two.files.some((f) => f.path === 'utils/fallback.ts' && f.content.includes("type: 'fallback locator'")));
  const pom = generate(stepsFrom([{ ...raw[0], fallback: button('Save it') }], ctx()), { ...options, style: 'pom' });
  assert.ok(pom.files.some((f) => f.path.startsWith('pages/') && f.content.includes('withFallback(')));
});

test('memory: four files per website, no private data, and nothing is written over a file that a person broke', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vortex-memory-'));
  try {
    const m = createMemory(dir), site = siteOf('http://127.0.0.1:4900/x');
    assert.equal(site, '127.0.0.1_4900');
    const rule = m.makeRule('Write to  help@shop.test', null);
    assert.equal(rule.text, 'Write to [email]');
    m.putRule(site, rule); m.putRule(site, rule);
    assert.equal(m.rules(site).length, 1);
    m.sawTest(site, 'a/b', 'Run 2 failed'); m.sawTest(site, 'a/b', null);
    assert.ok(m.flaky(site)[0].stable_since);
    fs.writeFileSync(m.file(site, 'business_rules'), '{ "rules": [ oops');
    assert.equal(codeOf(() => m.putRule(site, rule)), 'MEMORY_BROKEN');
    assert.equal(codeOf(() => m.rules('../../etc')), 'BAD_INPUT');
  } finally { fs.rmSync(dir, { recursive: true }); }
  assert.equal(screenName('http://a.test/orders/48213?x=1'), '/orders/:id');
});

test('gaps: what no test uses, what was never typed, and bugs of the same page; never an expected result', () => {
  const nodes = nodesOf({ kind: 'button', name: 'Save' }, { kind: 'button', name: 'Print' }, { kind: 'field', name: 'Email', code: 'email' }, { testId: 'total', text: '$12' }), screen = screenSeen(pageOf(nodes), maskNodes(nodes), []);
  assert.ok(!JSON.stringify(screen).includes('$12'), 'a result of today is not kept');
  const steps = stepsFrom([{ do: 'click', element: button('Save') }], ctx());
  const s = suggest({ screen, tests: [{ test: 'm/t', steps }], rules: [], flaky: [], bugs: [{ id: 'bug-1', title: 'Save loses the email', screen: '/', expected: 'kept', actual: 'empty', expected_from: 'story', test: null, status: 'open', found: '' }] });
  assert.deepEqual(s.untested_elements.map((e) => e.name), ['Print', 'Email', 'total']);
  assert.ok(s.untested_inputs[0].not_tested.length > 2);
  assert.equal(s.similar_past_bugs[0].id, 'bug-1');
});

const faults = (...specs: Spec[]) => checkPage(pageOf(nodesOf(...specs)), (n) => n.name || n.text).map((p) => p.kind);
test('page faults are found, and ordinary pages are left alone', () => {
  const b = (name: string, x: number, y: number, w = 100, h = 36): Spec => ({ kind: 'button', tag: 'button', name, at: [x, y, w, h] });
  assert.deepEqual(faults(b('A', 0, 0), b('B', 60, 10)), ['overlap']);
  assert.deepEqual(faults(b('A', 0, 0), b('B', 110, 0), b('C', 220, 0)), []);
  assert.deepEqual(faults({ kind: 'box', at: [0, 0, 500, 300] }, { ...b('A', 20, 0), in: 0 }, { ...b('B', 20, 50), in: 0 }, { ...b('C', 29, 100), in: 0 }, { ...b('D', 20, 150), in: 0 }), ['misaligned']);
  assert.deepEqual(faults({ text: 'A long sentence', cut: { x: true, y: false, dots: false } }), ['cut_off']);
  assert.deepEqual(faults({ kind: 'image', tag: 'img', name: 'Shoe', image: 'broken' }), ['broken_image']);
});

test('a comparison names texts, buttons and order; a jump needs a real distance', () => {
  const side = (...names: string[]) => { const nodes = nodesOf(...names.map((name, i): Spec => ({ kind: 'button', tag: 'button', name, text: name, at: [0, i * 50, 100, 36] }))), read = pageOf(nodes); return { screen: { name: 's', site: 'a', url: URL0, at: '', window: '1000x800', items: itemsOf(read, maskNodes(nodes)) } satisfies SavedScreen, img: null }; };
  assert.deepEqual(compare(side('Save', 'Print'), side('Save', 'Print')).differences, []);
  assert.match(compare(side('Save', 'Print'), side('Save', 'Print it')).differences[0].what, /"Print" is "Print it"/);
  assert.equal(compare(side('Save', 'Print', 'Close'), side('Print', 'Save', 'Close')).differences[0].kind, 'order');
  const shift = (dy: number) => jumps([{ at: 1000, value: 0.1, moved: [{ name: 'News', dy }] }], 0, 800);
  assert.equal(shift(200)[0].flag, 'CONTENT_JUMPED');
  assert.deepEqual(shift(5), []);
});
