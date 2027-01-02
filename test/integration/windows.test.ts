// Tests, Results, Help and More: every window fits a laptop, saved tests show their last result, and a failed run leads back to its step.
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

it('shows saved tests with their last result, runs them from the list, keeps every result, and opens the step that failed', { timeout: 120000 }, async () => {
  const site = await startFixtureServer(0);
  fs.mkdirSync(path.join(ROOT, '.tmp'), { recursive: true });
  const root = fs.mkdtempSync(path.join(ROOT, '.tmp', 'windows-'));
  initProject(root);
  const viewport = { width: 1280, height: 720 };
  const s = await RecorderSession.launch({ url: site.url, viewport, headless: true, testIdAttr: 'data-testid', ui: true });
  const panel = await startPanel(s, { frameworkRoot: root, module: 'my-product', cwd: root, outDir: path.join(root, 'tests'), port: 0, overwrite: false, gen: { flowName: 'recorded flow', viewport, style: 'pom', keepSecrets: false } });
  const browser = await chromium.launch();
  try {
    const ui = await browser.newPage({ viewport: { width: 1366, height: 600 } });
    const errors: string[] = [];
    ui.setDefaultTimeout(10000);
    ui.on('pageerror', (e) => errors.push(e.message));
    await s.start();
    const page = s.pages[0];
    await ui.goto(panel.url);

    // ---- nothing saved yet
    await ui.getByRole('button', { name: 'Tests', exact: true }).click();
    await ui.getByText('No saved tests yet').waitFor();
    assert.ok(await ui.locator('#runAll').isDisabled());

    // ---- every window and the menu are inside a low page, with title and main button in view
    await ui.keyboard.press('Escape');
    const problems = await ui.evaluate(`(() => {
      const found = [], inside = (e) => { const r = e.getBoundingClientRect(); return r.top >= 0 && r.left >= 0 && r.bottom <= innerHeight && r.right <= innerWidth; };
      for (const d of document.querySelectorAll('dialog')) {
        d.showModal();
        const body = d.querySelector('.dlg-body');
        body.scrollTop = body.scrollHeight;
        if (!inside(d) || !inside(d.querySelector('h2'))) found.push(d.id);
        if ([...d.querySelectorAll('.dlg-hd button, .dlg-ft button')].some((b) => !inside(b))) found.push(d.id + ' button');
        d.close();
      }
      return found;
    })()`);
    assert.deepEqual(problems, []);
    await ui.locator('#openMore').click();
    const menu = (await ui.locator('#moreMenu').boundingBox())!;
    assert.ok(menu.x >= 0 && menu.x + menu.width <= 1366 && menu.y + menu.height <= 600);
    await ui.keyboard.press('Escape');

    // ---- record, save, run
    await page.getByPlaceholder('Username').fill('standard_user');
    await page.getByPlaceholder('Password').fill('secret_sauce');
    await page.getByRole('button', { name: 'Login' }).click();
    await page.waitForURL(/inventory/);
    await s.idle();
    await ui.locator('.card').nth(3).waitFor();
    assert.equal(await ui.locator('.card').nth(2).locator('.warn').count(), 0, 'a password that is handled well is not a warning');
    await ui.locator('#flowName').fill('Sign in');
    await ui.getByRole('button', { name: 'Save files', exact: true }).click();
    await ui.locator('#savedPath', { hasText: /^tests.my-product.sign-in.specs.sign-in\.spec\.ts$/ }).waitFor();
    assert.match((await ui.locator('#runSaved').getAttribute('class'))!, /primary/, 'running is the next thing to do');
    await ui.getByRole('button', { name: 'Tests', exact: true }).click();
    await ui.locator('.test', { hasText: 'Not run yet' }).getByRole('button', { name: 'Run' }).click();
    await ui.locator('#runTitle', { hasText: 'Test passed' }).waitFor({ timeout: 40000 }); // with the password typed while recording
    await ui.getByRole('button', { name: 'Tests', exact: true }).click();
    await ui.locator('.test .stat.passed').waitFor();
    await ui.keyboard.press('Escape');

    // ---- a change that is not saved is said, and a check that fails is explained
    await ui.locator('.card').nth(3).locator('input.note').fill('the front door');
    await ui.locator('#flowName').focus();
    await ui.locator('#saveInfo', { hasText: 'not saved yet' }).waitFor();
    assert.match((await ui.locator('#save').getAttribute('class'))!, /primary/);
    const spec = path.join(root, 'tests/my-product/sign-in/specs/sign-in.spec.ts');
    fs.writeFileSync(spec, fs.readFileSync(spec, 'utf8').replace('inventory\\.html', 'welcome\\.html'));
    await ui.getByRole('button', { name: 'Tests', exact: true }).click();
    await ui.locator('#runAll').click();
    await ui.locator('#runTitle', { hasText: 'All tests: 1 failed' }).waitFor({ timeout: 40000 });
    assert.equal(await ui.locator('#why').getByRole('button', { name: 'Fix this step' }).count(), 0, 'a run of all tests is not about the steps shown here');
    await ui.getByRole('button', { name: 'Tests', exact: true }).click();
    await ui.locator('.test', { hasText: 'Failed' }).getByRole('button', { name: 'Why?' }).click();
    await ui.locator('#runDetail .why h3', { hasText: 'A different page was open' }).waitFor();
    assert.equal(await ui.locator('#runDetail pre').isVisible(), false, 'the technical part is folded');
    assert.ok(await ui.locator('#runDetail img').evaluate((i: HTMLImageElement) => i.decode().then(() => i.naturalWidth > 100)));
    assert.equal(await ui.locator('#runList button').count(), 2);
    await ui.locator('#runFilter').selectOption('passed');
    await ui.locator('#runDetail .stat.passed').waitFor();
    await ui.locator('#runFilter').selectOption('failed');
    await ui.locator('#runDetail').getByRole('button', { name: 'Fix this step' }).click();
    assert.equal(await ui.evaluate(() => (document.activeElement!.closest('.card') as HTMLElement).dataset.id), s.steps[3].id);
    assert.equal(s.steps[3].comment, 'the front door', 'changes that were not saved are kept');

    // ---- files are given out only when the run names them
    const id = panel.state().framework!.run && ((await (await fetch(new URL('/api/project', panel.url))).json()) as { runs: { id: string }[] }).runs[0].id;
    for (const bad of [`/api/project/evidence?id=${id}&test=7`, '/api/project/evidence?id=..%2F..&test=0', `/api/project/run?id=..%2F..%2Ftests`])
      assert.ok((await fetch(new URL(bad, panel.url))).status >= 400, bad);
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
    await panel.close();
    await s.close();
    await site.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
});
