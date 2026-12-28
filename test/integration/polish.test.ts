// The first minutes with the recorder: an unnamed test, a long step list, a run that passes.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { it } from 'node:test';
import { chromium } from 'playwright';
import { startFixtureServer } from '../../src/fixtures/server';
import { initProject } from '../../src/framework/init';
import { RecorderSession } from '../../src/recorder/session';
import { startPanel } from '../../src/server/panel';
import { ROOT } from './helpers';

it('shows code and advice before the test has a name, asks for the name, keeps the newest step in view, and stays quiet after a pass', { timeout: 100000 }, async () => {
  const site = await startFixtureServer(0);
  fs.mkdirSync(path.join(ROOT, '.tmp'), { recursive: true });
  const root = fs.mkdtempSync(path.join(ROOT, '.tmp', 'polish-'));
  initProject(root);
  const viewport = { width: 1280, height: 720 };
  const s = await RecorderSession.launch({ url: site.url, viewport, headless: true, testIdAttr: 'data-testid', ui: true });
  const panel = await startPanel(s, { frameworkRoot: root, module: 'my-product', cwd: root, outDir: path.join(root, 'tests'), port: 0, overwrite: false, gen: { flowName: 'recorded flow', viewport, style: 'pom', keepSecrets: false } });
  const browser = await chromium.launch();
  try {
    const ui = await browser.newPage({ viewport: { width: 1366, height: 768 } });
    const errors: string[] = [];
    ui.setDefaultTimeout(10000);
    ui.on('pageerror', (e) => errors.push(e.message));
    await s.start();
    const page = s.pages[0];
    await ui.goto(panel.url);
    await page.getByPlaceholder('Username').fill('standard_user');
    await page.getByPlaceholder('Password').fill('secret_sauce');
    await page.getByRole('button', { name: 'Login' }).click();
    await page.waitForURL(/inventory/);
    await s.idle();
    const add = page.getByRole('listitem').filter({ hasText: 'Trail Backpack' }).getByRole('button');
    await add.hover();
    // the recorder's own UI is in a closed shadow root: read it the way the developer tools do
    const cdp = await page.context().newCDPSession(page);
    const outline = async () => {
      const { root } = await cdp.send('DOM.getDocument', { depth: -1, pierce: true });
      const all: { attributes?: string[]; nodeName: string; children?: any[]; shadowRoots?: any[] }[] = [];
      const walk = (n: any) => { all.push(n); [...(n.shadowRoots ?? []), ...(n.children ?? [])].forEach(walk); };
      walk(root);
      const attr = (n: any, name: string) => { const i = (n.attributes ?? []).indexOf(name); return i < 0 ? '' : n.attributes[i + 1]; };
      const bar = all.find((n) => attr(n, 'data-tphub-bar'))!;
      return { brand: bar.children!.find((n) => n.nodeName === 'STRONG').children[0].nodeValue, shown: /display: block/.test(attr(all.find((n) => attr(n, 'class').split(' ')[0] === 'outline'), 'style')) };
    };
    assert.deepEqual(await outline(), { brand: 'Vortex', shown: true });
    await add.click();
    await s.idle();
    assert.equal((await outline()).shown, false, 'the old outline is gone after the click');

    // the code and the advice are there, the name field is empty, nothing can be edited yet
    await ui.locator('.card').nth(4).waitFor();
    assert.equal(await ui.locator('#flowName').inputValue(), '');
    assert.match((await ui.locator('#preview').textContent())!, /new InventoryPage\(page\)/);
    assert.doesNotMatch((await ui.locator('#preview').textContent())!, /cannot be shown|failed/);
    assert.ok(await ui.locator('#editCode').isDisabled());
    assert.equal(panel.state().genError, null);
    const refused = await fetch(new URL('/api/code', panel.url), { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ path: panel.state().files[0].path, content: '// x' }) });
    assert.match(((await refused.json()) as { error: string }).error, /name first/);
    const accepted = s.steps[4].suggestions.find((g) => g.accepted)!;
    await fetch(new URL('/api/step/' + s.steps[4].id, panel.url), { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ suggestion: { id: accepted.id, accepted: false } }) });
    await ui.locator('#reviewOpen').filter({ hasText: 'to check' }).waitFor();

    // the title of the newest step stays in view although its details are taller than the list
    await ui.setViewportSize({ width: 1366, height: 560 });
    await fetch(new URL('/api/step/' + s.steps[4].id, panel.url), { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ suggestion: { id: accepted.id, accepted: true } }) });
    await ui.waitForFunction(() => {
      const list = document.getElementById('steps')!.getBoundingClientRect(), title = Array.from(document.querySelectorAll('.card .title')).pop()!.getBoundingClientRect();
      return title.top >= list.top && title.bottom <= list.bottom;
    });
    // scrolling away is respected
    await ui.locator('#steps').evaluate((e) => { e.scrollTop = 0; });
    s.emit('update');
    await ui.waitForTimeout(300);
    assert.equal(await ui.locator('#steps').evaluate((e) => e.scrollTop), 0);
    await ui.setViewportSize({ width: 1366, height: 768 });

    // saving without a name leads to the name
    await ui.getByRole('button', { name: 'Save files', exact: true }).click();
    await ui.locator('#toast').filter({ hasText: 'Give the test a name first' }).waitFor();
    assert.equal(await ui.evaluate(() => document.activeElement!.id), 'flowName');
    await ui.keyboard.type('Buy a backpack');
    await ui.getByRole('button', { name: 'Save files', exact: true }).click();
    await ui.locator('#toast').filter({ hasText: 'Next: Run saved test' }).waitFor();
    assert.equal(await ui.locator('#editCode').isDisabled(), false);

    await ui.getByRole('button', { name: 'Run saved test' }).click();
    await ui.locator('#runTitle').filter({ hasText: /Test (passed|failed)/ }).waitFor({ timeout: 60000 });
    assert.match((await ui.locator('#runTitle').textContent())!, /^Test passed in [\d.]+ (ms|s)$/);
    assert.equal(await ui.locator('#runDetails').evaluate((d) => (d as HTMLDetailsElement).open), false);
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
    await panel.close();
    await s.close();
    await site.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
});
