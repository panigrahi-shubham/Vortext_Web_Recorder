// Recording by the person, writing, running and verifying tests, and the memory, all through the tools for a connected AI.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { agentIn } from '../support/agent';
import { startFixtureServer, type FixtureServer } from '../../src/fixtures/server';
import { startSite } from '../support/site';

const { agent, call, code, answered, press, root } = agentIn('tests');
let shop: FixtureServer, site: Awaited<ReturnType<typeof startSite>>;
const button = (name: string) => ({ by: 'role', role: 'button', name }), total = { by: 'test_id', value: 'total' };
before(async () => { process.env.VORTEX_TEST_RECORDER = '1'; shop = await startFixtureServer(); site = await startSite(); });
after(async () => { await agent.close(); await shop.close(); await site.close(); });
const finish = async (r: any) => { while (r.finished === false) r = await call('get_job', { job_id: r.job_id }); return r; };
const write = (name: string, steps: object[], checks: object[], more = {}) => call('generate_test', { module: 'ai', name, steps, checks, ...more });
const verified = async (t: string) => finish(await call('verify_test', { test: t }));

test('the person records, the password stays out, and the test passes and is verified', { timeout: 120_000 }, async () => {
  await call('lock_device', { url: shop.url, picture: false });
  await call('start_recording', { name: 'Login and add to cart' });
  assert.equal(await code('get_screen'), 'RECORDING');
  const s = agent.recorder()!, p = s.pages[0];
  await p.getByPlaceholder('Username').fill('standard_user');
  await p.getByPlaceholder('Password').fill('secret_sauce');
  await p.getByRole('button', { name: 'Login' }).click(); await s.idle();
  await p.getByRole('button', { name: 'Add to cart' }).first().click(); await s.idle();
  await press('I am done');
  const r = await call('stop_recording');
  assert.equal(r.steps.length, 5);
  assert.ok(!JSON.stringify(r).includes('secret_sauce'));
  const kept = path.join(root, '.tmp', 'agent', 'recordings');
  for (const f of fs.readdirSync(kept)) assert.ok(!fs.readFileSync(path.join(kept, f), 'utf8').includes('secret_sauce'));
  const t = await call('generate_test', { module: 'cart', checks: [{ kind: 'text', element: { by: 'test_id', value: 'cart-badge' }, expected: '1', expected_from: 'story' }] });
  assert.deepEqual([t.test, t.checks], ['cart/login-and-add-to-cart', 1]);
  assert.match(t.code, /withFallback\(/);
  assert.equal(await code('generate_test', { module: 'cart' }), 'EXISTS');
  const v = await verified(t.test);
  assert.equal(v.verdict, 'VERIFIED', JSON.stringify(v));
  assert.deepEqual([v.runs.length, v.changed_value.test_failed_as_it_should, v.runs.every((x: any) => x.pictures > 0)], [3, true, true]);
  assert.deepEqual(fs.readdirSync(path.join(root, 'tests')).filter((f) => f.startsWith('.verify')), [], 'the changed copies are gone');
  assert.deepEqual(fs.readdirSync(root).filter((f) => f.startsWith('.verify')), []);
});

test('a fault in the website is found, although the recorder had ticked a check of its own before', { timeout: 120_000 }, async () => {
  shop.setMutation((file, body) => (file === '/app.js' ? body.replace('b.textContent = String(n)', 'b.textContent = String(n && n + 1)') : body));
  try {
    const v = await verified('cart/login-and-add-to-cart');
    assert.equal(v.verdict, 'POSSIBLE APP BUG', JSON.stringify(v));
    assert.deepEqual([v.possible_bug.expected, v.possible_bug.website_shows, v.possible_bug.expected_from], ['1', '2', 'story']);
  } finally { shop.setMutation('none'); }
});

test('the other verdicts: weak check, possible app bug, flaky, could not run', { timeout: 160_000 }, async () => {
  await call('lock_device', { url: site.url, picture: false });
  await call('do_action', { action: 'open_page', url: '/flaky', pictures: 'none' });
  const add = { do: 'click', element: button('Add one') };
  const weak = await write('only visible', [add], [{ kind: 'visible', element: total, expected_from: 'story' }]);
  assert.equal((await verified(weak.test)).verdict, 'WEAK CHECK');
  const copied = await write('copied value', [add], [{ kind: 'text', element: total, expected: '1', expected_from: 'unconfirmed' }]);
  assert.equal(copied.unconfirmed_checks, 1);
  assert.equal((await verified(copied.test)).verdict, 'WEAK CHECK');
  const bug = await write('adds two', [add], [{ kind: 'text', element: total, expected: '2', expected_from: 'story' }]), b = await verified(bug.test);
  assert.equal(b.verdict, 'POSSIBLE APP BUG', JSON.stringify(b));
  assert.deepEqual([b.possible_bug.expected, b.possible_bug.website_shows, b.possible_bug.expected_from], ['2', '1', 'story']);
  const flaky = await write('stock', [{ do: 'open_page', url: `${site.url}/flaky` }, { do: 'click', element: button('Check stock') }], [{ kind: 'text', element: { by: 'test_id', value: 'stock' }, expected: '5 left', expected_from: 'person' }]);
  assert.equal((await verified(flaky.test)).verdict, 'FLAKY');
  assert.equal((await call('read_memory', { about: 'known_flaky' })).known_flaky[0].test, 'ai/stock');
  fs.appendFileSync(path.join(weak.folder, 'specs', 'only-visible.spec.ts'), '// by hand\n');
  assert.equal((await verified(weak.test)).verdict, 'COULD NOT RUN');
  assert.equal(await code('generate_test', { module: 'ai', name: 'only visible', steps: [add], replace: true }), 'EDITED_BY_HAND');
});

test('a risky test waits for the person; a fallback in a run is reported', { timeout: 60_000 }, async () => {
  const del = await write('delete home', [{ do: 'click', element: { by: 'row', role: 'listitem', row_text: 'Home', inside: button('Delete') } }], [{ kind: 'contains', element: { by: 'css', value: '#deleted' }, expected: 'gone', expected_from: 'story' }]);
  assert.equal((await answered('Refuse', 'run_test', { test: del.test })).refused_by_person, true);
  const ok = await finish(await answered('Allow once', 'run_test', { test: del.test }));
  assert.equal(ok.status, 'passed', JSON.stringify(ok));
  const second = await write('with fallback', [{ do: 'click', element: button('Add 1'), fallback: { by: 'test_id', value: 'add' } }], [{ kind: 'text', element: total, expected: '1', expected_from: 'story' }]);
  const r = await finish(await call('run_test', { test: second.test }));
  assert.equal(r.status, 'passed', JSON.stringify(r));
  assert.equal(r.fallback_used.length, 1);
});

test('rules and bugs need the person; gaps are suggested without expected results', async () => {
  await call('lock_device', { url: site.url, picture: false });
  const no = await answered('Refuse', 'remember', { what: 'business_rule', text: 'Add one raises the total by one.', screen: '/' });
  assert.equal(no.refused_by_person, true);
  assert.deepEqual((await call('read_memory')).business_rules, []);
  const yes = await answered('Allow once', 'remember', { what: 'business_rule', text: 'Add one raises the total by one.', screen: '/' });
  await answered('Allow once', 'remember', { what: 'past_bug', text: 'Total stays 0', screen: '/', expected: '1', actual: '0', expected_from: 'story' });
  assert.equal(await code('remember', { what: 'business_rule', text: 'Call 9876543210 for help' }), 'PRIVATE');
  const s = await call('suggest_cases'), all = JSON.stringify(s);
  assert.match(all, new RegExp(yes.remembered));
  assert.match(all, /Total stays 0/);
  assert.equal(await code('generate_test', { module: 'ai', name: 'rule', steps: [{ do: 'click', element: button('Add one') }], checks: [{ kind: 'text', element: total, expected: '1', expected_from: 'business_rules', rule: 'rule-00000000' }] }).then((c) => c === 'no error'), false);
  await answered('Allow once', 'forget', { id: yes.remembered });
  assert.deepEqual((await call('read_memory', { about: 'business_rules' })).business_rules, []);
});
