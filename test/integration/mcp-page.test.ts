// The tools for a connected AI in a real browser: looking, acting, asking the person, evidence, layout, conditions.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { agentIn } from '../support/agent';
import { startSite } from '../support/site';

const { agent, call, code, answered } = agentIn('page');
let site: Awaited<ReturnType<typeof startSite>>;
const button = (name: string, exact = true) => ({ by: 'role', role: 'button', name, exact }), quiet = { pictures: 'none' };
const go = (url: string, more = {}) => call('do_action', { action: 'open_page', url: site.url + url, ...quiet, ...more });
before(async () => { site = await startSite(); });
after(async () => { await agent.close(); await site.close(); });

test('a website must be locked first; the page comes back without private data', async () => {
  assert.equal(await code('get_screen'), 'NOT_LOCKED');
  const r = await call('lock_device', { url: site.url });
  const all = JSON.stringify({ ...r, picture: null });
  assert.match(all, /Call \[phone\] or write to \[email\]/);
  assert.ok(!/98765|buyer@/.test(all));
  assert.ok(r.picture.data.length > 1000);
  assert.ok(r.elements.some((e: string) => /^e\d+ button "Add one"/.test(e)));
});

test('a click returns what appeared; typing into a list or a field checks what it is', async () => {
  const seen = await call('get_screen'), ref = seen.elements.find((e: string) => e.includes('"Add one"')).split(' ')[0];
  const r = await call('do_action', { action: 'click', element: ref, screen_id: seen.screen_id });
  assert.deepEqual([r.action_done, r.nothing_changed, r.appeared.includes('1'), r.stands_still], [true, false, true, true]);
  assert.ok(r.before.picture && r.after.picture);
  assert.equal(await code('do_action', { action: 'type', locator: button('Add one'), text: 'x' }), 'NOT_A_FIELD');
  assert.equal(await code('do_action', { action: 'click', element: 'e999' }), 'NO_ELEMENT');
  const s = await call('do_action', { action: 'select', locator: { by: 'role', role: 'combobox' }, option: 'Delhi', ...quiet });
  assert.ok(s.appeared.includes('Delhi'));
});

test('deleting waits for the person: refused does nothing, allowed works once, and the row is named', async () => {
  const first = { by: 'row', role: 'listitem', row_text: 'Home', inside: button('Delete') }, act = { action: 'click', locator: first, ...quiet };
  const no = await answered('Refuse', 'do_action', act);
  assert.deepEqual([no.action_done, no.refused_by_person], [false, true]);
  assert.match(no.action, /next to "Home"/);
  assert.ok((await call('get_screen', { picture: false })).elements.some((e: string) => e.includes('Home')));
  const yes = await answered('Allow once', 'do_action', act);
  assert.deepEqual([yes.action_done, yes.approved_by_person], [true, true]);
  assert.ok(yes.appeared.includes('Home is gone'));
  const call2 = await answered('Refuse', 'do_action', { action: 'click', locator: { by: 'role', role: 'link', name: 'Phone us' }, ...quiet });
  assert.equal(call2.action_done, false);
});

test('a question of the browser is cancelled, and accepted only with its exact words', async () => {
  const act = { action: 'click', locator: button('Leave'), ...quiet }, no = await call('do_action', act);
  assert.deepEqual(no.browser_boxes, [{ type: 'confirm', message: 'Leave the group?', answered: 'dismiss' }]);
  assert.ok(no.appeared.includes('stayed'));
  assert.ok((await call('do_action', { ...act, dialog: { answer: 'accept', text: 'Something else' } })).browser_boxes[0].answered === 'dismiss');
  assert.ok((await call('do_action', { ...act, dialog: { answer: 'accept', text: 'Leave the group?' } })).appeared.includes('left'));
});

test('a point needs an expectation and, on a drawing, the person', async () => {
  const seen = await call('get_screen'), at = agent.tab()!.page().locator('#c'), box = (await at.boundingBox())!, x = box.x + 50, y = box.y + 20;
  assert.ok(seen.picture);
  assert.equal(await code('do_action', { action: 'click', x, y }), 'BAD_INPUT');
  const r = await answered('Allow once', 'do_action', { action: 'click', x, y, expect: { text: 'Drawing was clicked' }, pictures: 'after' });
  assert.equal(r.expected_seen, true);
});

test('a second locator is used only when the first fails, and is reported; private locators are left out', async () => {
  const r = await call('do_action', { action: 'click', locator: { by: 'test_id', value: 'plus' }, fallbacks: [{ by: 'test_id', value: 'add' }], ...quiet });
  assert.equal(r.fallback_used.length, 1);
  assert.match(r.fallback_used[0].why, /nothing|no element|not/i);
  await assert.rejects(call('do_action', { action: 'select', locator: { by: 'label', value: 'City' }, option: 'Pune' }), /"role": "combobox", "name": "City"/);
  const l = await call('get_locators', { locator: { by: 'test_id', value: 'add' } });
  assert.deepEqual(l.best.locator, { by: 'test_id', value: 'add' });
  assert.notEqual(l.fallback.locator.by, 'test_id');
  assert.ok(l.best.confidence > l.fallback.confidence && l.point.confidence === 10);
});

test('errors of the page and the server are reported, new tabs are followed, other websites are not shown', async () => {
  const r = await call('do_action', { action: 'click', locator: button('Break'), ...quiet });
  assert.ok(r.new_errors >= 1);
  assert.ok((await call('get_logs')).errors.some((e: any) => e.kind === 'script'));
  await call('do_action', { action: 'click', locator: button('Ask server'), ...quiet });
  assert.ok((await call('get_logs')).errors.some((e: any) => e.kind === 'server' && /500/.test(e.what)));
  const tab = await call('do_action', { action: 'click', locator: { by: 'role', role: 'link', name: 'Second page' }, ...quiet });
  assert.equal(tab.after.title, 'Second');
  const back = await call('do_action', { action: 'click', locator: button('Close me'), ...quiet });
  assert.equal(back.after.title, 'Addresses');
  assert.equal(await code('do_action', { action: 'open_page', url: 'https://example.com' }), 'OTHER_SITE');
});

test('late content is waited for; loading without end, a blank page and a jump are flagged with times', async () => {
  const late = await call('do_action', { action: 'click', locator: button('Start'), expect: { text: 'Ready now' }, ...quiet });
  assert.equal(late.expected_seen, true);
  const slow = await go('/slow', { wait_seconds: 2, pictures: 'way' });
  assert.ok(slow.screen_problems.some((f: any) => f.flag === 'STILL_LOADING' && f.at_the_end), JSON.stringify(slow.screen_problems));
  assert.ok(slow.way.picture);
  assert.ok((await go('/blank')).screen_problems.some((f: any) => f.flag === 'BLANK_PAGE'));
  await go('/jump');
  await new Promise((r) => setTimeout(r, 1300));
  const jump = await call('get_screen', { picture: false });
  assert.ok(jump.screen_problems?.some((f: any) => f.flag === 'CONTENT_JUMPED'), JSON.stringify(jump.screen_problems));
  assert.deepEqual((await go('/good')).screen_problems, []);
});

test('check_screen finds the planted faults and nothing on a good page; compare_screens finds the differences', async () => {
  const good = await call('check_screen', { expected: [{ by: 'text', value: 'Delivery on Monday' }] });
  assert.equal(good.problem_count, 0, JSON.stringify(good.problems));
  await call('compare_screens', { save_as: 'summary' });
  await go('/bad');
  const bad = await call('check_screen', { expected: [{ by: 'name', value: 'Save order' }, { by: 'text', value: 'Total' }] }), kinds = new Set(bad.problems.map((p: any) => p.problem));
  for (const k of ['overlap', 'cut_off', 'broken_image', 'missing']) assert.ok(kinds.has(k), `${k} ${JSON.stringify(bad.problems)}`);
  const diff = await call('compare_screens', { with: 'summary' });
  assert.ok(diff.differences.some((d: any) => d.kind === 'image') && diff.side_by_side.picture);
  assert.equal(await code('compare_screens', { with: 'unknown' }), 'NO_SCREEN');
});

test('conditions change the browser and always come back', async () => {
  const off = await call('set_condition', { condition: 'offline', picture: false });
  assert.deepEqual(off.active, ['offline']);
  assert.match((await call('do_action', { action: 'reload', ...quiet }).catch((e) => ({ warning: e.message }))).warning, /offline|DISCONNECTED/);
  assert.equal((await call('set_condition', { condition: 'normal' })).active.length, 0);
  await go('/good');
  const page = agent.tab()!.page(), dark = () => page.evaluate('matchMedia("(prefers-color-scheme: dark)").matches');
  await call('set_condition', { condition: 'dark_mode', picture: false });
  assert.equal(await dark(), true);
  await call('set_condition', { condition: 'narrow', picture: false });
  assert.ok((page.viewportSize()?.width ?? 999) < 500);
  await call('set_condition', { condition: 'background' });
  assert.equal(await code('get_screen'), 'AWAY');
  const back = await call('set_condition', { condition: 'normal', picture: false });
  assert.deepEqual([back.active, await dark(), page.viewportSize()], [[], false, { width: 1280, height: 800 }]);
});

test('passwords are typed by name only, and never come back', async () => {
  await go('/form');
  const pw = { by: 'label', value: 'Password' };
  assert.equal(await code('do_action', { action: 'type', locator: pw, text: 'abc' }), 'SECRET_FIELD');
  assert.equal(await code('do_action', { action: 'type', locator: pw, secret_name: 'TEST_NOT_THERE' }), 'NO_SECRET');
  assert.equal(await code('do_action', { action: 'type', locator: pw, secret_name: 'PATH' }), 'BAD_INPUT');
  process.env.TEST_JOIN = 'open-sesame-42';
  const r = await call('do_action', { action: 'type', locator: pw, secret_name: 'TEST_JOIN' });
  assert.ok(!JSON.stringify(r).includes('open-sesame'));
  await call('do_action', { action: 'type', locator: { by: 'label', value: 'Name' }, text: 'Asha', ...quiet });
  assert.ok((await call('do_action', { action: 'press', key: 'Enter', ...quiet })).appeared.includes('Welcome Asha'));
});
