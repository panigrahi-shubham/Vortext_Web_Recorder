// From a failed run back to the step: "Fix this step", "Things to check", Undo after delete, and a login that runs from the panel.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { it } from 'node:test';
import { chromium } from 'playwright';
import { initProject } from '../../src/framework/init';
import { RecorderSession } from '../../src/recorder/session';
import { startPanel } from '../../src/server/panel';
import { ROOT } from './helpers';

const PASSWORD = 'only-in-memory-7';
const VIEWPORT = { width: 1280, height: 800 };
const shop = (button: string) => `<!doctype html><title>Shop</title><h1>Shop</h1>
<div role="dialog" aria-label="Cookies" id="c"><button onclick="c.remove()">Accept all</button></div>
<label>User <input id="u"></label><label>Password <input id="p" type="password"></label>
<button onclick="fetch('/login',{method:'POST',body:p.value}).then(r=>r.text()).then(t=>{o.textContent=t})">${button}</button><p id="o" role="status"></p>`;

it('leads from a failed run to the step, and runs a login without saving the password', { timeout: 150_000 }, async () => {
  fs.mkdirSync(path.join(ROOT, '.tmp'), { recursive: true });
  const root = fs.mkdtempSync(path.join(ROOT, '.tmp', 'fix-step-'));
  initProject(root);
  let button = 'Sign in';
  const site = http.createServer((q, r) => {
    r.setHeader('content-type', 'text/html');
    if (q.url !== '/login') return void r.end(q.url === '/' ? shop(button) : '');
    let body = '';
    q.on('data', (d) => (body += d)).on('end', () => r.end(body === PASSWORD ? 'Welcome back' : 'Wrong password'));
  });
  await new Promise<void>((done) => site.listen(0, '127.0.0.1', done));
  const url = `http://127.0.0.1:${(site.address() as AddressInfo).port}/`;
  const session = await RecorderSession.launch({ url, viewport: VIEWPORT, headless: true, testIdAttr: 'data-testid', ui: false });
  const panel = await startPanel(session, { frameworkRoot: root, module: 'my-product', cwd: root, outDir: path.join(root, 'tests'), port: 0, overwrite: false, gen: { flowName: 'sign in', viewport: VIEWPORT, style: 'pom', keepSecrets: false } });
  const browser = await chromium.launch({ headless: true });
  try {
    await session.start();
    const page = session.pages[0];
    await page.getByRole('button', { name: 'Accept all' }).click();
    await session.idle();
    await page.getByLabel('User').fill('sam');
    await page.getByLabel('Password').fill(PASSWORD);
    await page.getByRole('button', { name: 'Sign in' }).click();
    await page.getByText('Welcome back').waitFor();
    await session.idle();
    assert.deepEqual(session.steps.map((s) => s.kind), ['goto', 'click', 'fill', 'fill', 'click']);
    const signIn = session.steps[4];
    const welcome = signIn.suggestions.find((s) => /Welcome back/.test(s.label))!;
    session.updateStep(signIn.id, { suggestion: { id: welcome.id, accepted: true } });

    const ui = await (await browser.newContext({ viewport: { width: 1100, height: 800 } })).newPage();
    ui.setDefaultTimeout(15_000);
    const errors: string[] = [];
    ui.on('pageerror', (e) => errors.push(e.message));
    await ui.goto(panel.url);

    // things to check: the popup, fixed with one click
    const review = ui.locator('#reviewOpen');
    await review.filter({ hasText: '1 thing to check' }).click();
    await ui.locator('#reviewList li', { hasText: 'Step 2: This looks like a popup' }).getByRole('button', { name: 'Skip if not shown' }).click();
    await review.waitFor({ state: 'hidden' });
    assert.equal(session.steps[1].optional, true);
    assert.equal(await ui.locator('#review').isVisible(), false);

    // a deleted step comes back where it was
    const before = session.steps.map((s) => s.id);
    await ui.locator('.card').nth(2).locator('[data-act=delete]').click();
    await ui.locator('#toast', { hasText: 'Step 3 deleted.' }).getByRole('button', { name: 'Undo' }).click();
    await ui.waitForFunction(() => document.querySelectorAll('.card').length === 5);
    assert.deepEqual(session.steps.map((s) => s.id), before);
    assert.equal(session.restoreStep(before[2]), false, 'only once');

    // the login passes with the typed password, which is in no file
    await ui.getByRole('button', { name: 'Save files', exact: true }).click();
    await ui.locator('#savedPath').filter({ hasText: 'sign-in.spec.ts' }).waitFor();
    await ui.getByRole('button', { name: 'Run saved test', exact: true }).click();
    await ui.locator('#runTitle.pass, #runTitle.fail').waitFor({ timeout: 60_000 });
    assert.equal(panel.state().framework!.run.code, 0, panel.state().framework!.run.output);
    const written = fs.readdirSync(root, { recursive: true, encoding: 'utf8' }).map((f) => path.join(root, f)).filter((f) => fs.statSync(f).isFile());
    assert.ok(written.length > 5);
    for (const f of written) assert.ok(!fs.readFileSync(f).includes(PASSWORD), `${f} contains the password`);
    assert.ok(!JSON.stringify(panel.state()).includes(PASSWORD));

    // the button gets another name: the failure opens that step
    button = 'Log in';
    await ui.getByRole('button', { name: 'Run saved test', exact: true }).click();
    const fix = ui.getByRole('button', { name: 'Fix this step' });
    await fix.waitFor({ timeout: 90_000 });
    await ui.locator('.card .title').first().click(); // look at another step meanwhile
    await fix.click();
    const failed = ui.locator('.card.failed');
    assert.equal(await failed.count(), 1);
    assert.equal(await failed.getAttribute('data-id'), signIn.id);
    assert.ok(await failed.locator('.body').isVisible());
    assert.ok(await failed.getByRole('button', { name: 'Suggest better locator' }).isVisible());
    if (process.env.FIX_SHOT) await ui.screenshot({ path: process.env.FIX_SHOT });
    await failed.locator('[data-act=delete]').click();
    await ui.waitForFunction(() => document.querySelectorAll('.card').length === 4);
    await ui.getByRole('button', { name: 'Show the reason' }).click();
    await fix.click();
    await ui.locator('#toast', { hasText: 'This step was deleted' }).waitFor();
    assert.ok(await fix.isVisible(), 'the reason stays when there is no step to show');

    // another test is opened: its steps are not the ones that failed. Its password is not known any more.
    await panel.open('sign-in');
    await fix.waitFor({ state: 'detached' });
    assert.equal(await ui.locator('.card.failed').count(), 0);
    await review.click();
    await ui.locator('#reviewList li', { hasText: 'set TEST_PASSWORD before' }).waitFor();
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
    await panel.close();
    await session.close();
    site.closeAllConnections();
    site.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
});
