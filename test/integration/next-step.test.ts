// Suggested next steps with a real browser: a saved test teaches the recorder, and a new test is
// then built from the panel alone. The generated test must pass.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { chromium, type Browser, type Page } from 'playwright';
import { startFixtureServer, type FixtureServer } from '../../src/fixtures/server';
import { RecorderSession } from '../../src/recorder/session';
import { startPanel, type Panel } from '../../src/server/panel';
import { makeProject, ROOT, runPlaywright } from './helpers';

const VIEWPORT = { width: 1280, height: 720 };

describe('suggested next steps', { timeout: 180000 }, () => {
  let server: FixtureServer;
  let root: string;
  let browser: Browser;
  before(async () => {
    server = await startFixtureServer(0);
    fs.mkdirSync(path.join(ROOT, '.tmp'), { recursive: true });
    root = fs.mkdtempSync(path.join(ROOT, '.tmp', 'next-step-'));
    fs.mkdirSync(path.join(root, 'tests', 'shop'), { recursive: true });
    browser = await chromium.launch({ headless: true });
  });
  after(async () => {
    await browser?.close();
    await server?.close();
  });

  async function withRecorder(url: string, job: (s: RecorderSession, page: Page, panel: Panel) => Promise<void>) {
    const session = await RecorderSession.launch({ url, viewport: VIEWPORT, headless: true, testIdAttr: 'data-testid', ui: true });
    let panel: Panel | undefined;
    try {
      panel = await startPanel(session, { frameworkRoot: root, module: 'shop', cwd: root, outDir: path.join(root, 'tests'), port: 0, overwrite: false, gen: { flowName: 'recorded flow', viewport: VIEWPORT, style: 'pom', keepSecrets: false, baseURL: server.url } });
      await session.start();
      await job(session, session.pages[0], panel);
    } finally {
      await panel?.close();
      await session.close();
    }
  }
  const post = (panel: Panel, route: string, body: unknown = {}) => fetch(new URL(route, panel.url), { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const kinds = (s: RecorderSession) => s.steps.map((x) => `${x.kind} ${x.target?.name ?? ''}`.trim());

  it('builds and runs a new test from suggestions learned from a saved one', async () => {
    await withRecorder(server.url + '/', async (s, page, panel) => {
      await page.getByPlaceholder('Username').fill('standard_user');
      await page.getByPlaceholder('Password').fill('secret_sauce');
      await page.getByRole('button', { name: 'Login' }).click();
      await s.idle();
      await page.getByRole('listitem').filter({ hasText: 'Trail Backpack' }).getByRole('button', { name: 'Add to cart' }).click();
      await s.idle();
      await page.getByRole('link', { name: 'Cart' }).click();
      await s.idle();
      await post(panel, '/api/options', { flowName: 'Backpack in cart' });
      assert.equal((await post(panel, '/api/save')).status, 200);
    });

    await withRecorder(server.url + '/', async (s, page, panel) => {
      const ui = await browser.newPage({ viewport: { width: 1100, height: 800 } });
      const errors: string[] = [];
      ui.on('pageerror', (e) => errors.push(e.message));
      await ui.goto(panel.url);
      const first = (text: string) => ui.locator('.guess').first().filter({ hasText: text });

      await first('Username').waitFor();
      assert.equal(await first('Username').locator('input').inputValue(), 'standard_user');
      assert.match(await first('Username').innerText(), /1 of 1 saved test/);
      assert.equal(s.steps.length, 1, 'a suggestion does nothing by itself');
      await first('Username').hover();
      await ui.keyboard.press('1');

      await first('Password').waitFor();
      const password = first('Password').locator('input');
      assert.equal(await password.getAttribute('type'), 'password');
      assert.equal(await password.inputValue(), '', 'the password is asked for again');
      await ui.keyboard.press('1');
      assert.equal(s.steps.length, 2, 'one key does not type an unknown password');
      await password.pressSequentially('secret_sauce');
      await password.press('Enter');

      await first('Login').waitFor();
      assert.equal(await page.getByPlaceholder('Password').inputValue(), 'secret_sauce');
      assert.ok(!JSON.stringify(panel.state().guessing).includes('secret_sauce'));
      await first('Login').getByRole('button').click();
      await first('Trail Backpack').waitFor();
      assert.match(page.url(), /inventory/);
      await ui.keyboard.press('1');
      await first('link "Cart"').waitFor();
      await ui.keyboard.press('1');
      await ui.locator('.card').nth(5).waitFor();
      await s.idle();

      assert.deepEqual(kinds(s), ['goto', 'fill Username', 'fill Password', 'click Login', 'click Add to cart', 'click Cart']);
      assert.equal(s.steps[2].secret, true);
      assert.ok(s.steps[4].suggestions.some((g) => g.accepted && g.assertion.expected === '1'), 'accepted steps get their checks as usual');
      const list = (await ui.locator('#steps').boundingBox())!, title = (await ui.locator('.card').last().locator('.title').boundingBox())!;
      assert.ok(title.y >= list.y && title.y + title.height <= list.y + list.height, 'the step list still follows the newest step, with its title in view');
      assert.deepEqual(errors, []);
      await post(panel, '/api/options', { flowName: 'Built from suggestions' });
      const { dir } = makeProject('next-step', panel.files().filter((f) => !f.path.startsWith('recordings/')));
      const run = await runPlaywright(dir, { TPHUB_BASE_URL: server.url, TEST_PASSWORD: 'secret_sauce' });
      assert.equal(run.code, 0, run.output);
      await ui.close();
    });
  });

  it('guesses without saved tests, follows changes made by the page, and can be switched off', async () => {
    fs.mkdirSync(path.join(root, 'tests', 'empty'), { recursive: true });
    await withRecorder(server.url + '/checkout.html', async (s, page, panel) => {
      const until = async (what: string, ok: () => boolean) => {
        for (let i = 0; i < 80; i++) { if (ok()) return; await new Promise((r) => setTimeout(r, 100)); }
        assert.fail(`${what}: ${JSON.stringify(panel.state().guessing.guesses.map((g) => [g.step.kind, g.step.target?.name, g.reason]))}`);
      };
      const top = () => panel.state().guessing.guesses[0];
      const is = (kind: string, name: string) => () => top()?.step.kind === kind && top().step.target?.name === name;
      const take = (text?: string) => post(panel, '/api/guess', { id: top().id, text });

      await until('first field', is('fill', 'First Name'));
      assert.equal((await take()).status, 500, 'no text, no step');
      const old = top().id;
      assert.equal((await take('Asha')).status, 200);
      await until('next field', is('fill', 'Last Name'));
      assert.equal((await post(panel, '/api/guess', { id: old, text: 'x' })).status, 500, 'an old suggestion is refused');
      // the user can go on by hand at any time
      await page.getByLabel('Last Name').fill('Rao');
      await page.getByLabel('Last Name').blur();
      await s.idle();
      await until('field after the one typed by hand', is('fill', 'Postal Code'));
      await take('500038');
      await until('terms', is('check', 'I agree to the terms'));
      await take();
      await until('button', is('click', 'Continue'));
      await take();
      assert.deepEqual(kinds(s), ['goto', 'fill First Name', 'fill Last Name', 'fill Postal Code', 'check I agree to the terms', 'click Continue']);
      await s.idle();
      await new Promise((r) => setTimeout(r, 500));
      assert.ok(!panel.state().guessing.guesses.some((g) => /place order/i.test(g.step.target?.name ?? '')), 'ordering is never the recorder\'s idea');

      // the page changes without a recorded step
      await page.evaluate(() => { document.body.innerHTML = '<label>Coupon <input name="coupon" form="f"></label><label>Gift <input name="gift" form="f"></label><form id="f"></form>'; });
      await until('new content', is('fill', 'Coupon'));
      // pointing at a suggestion outlines the element and records nothing
      const count = s.steps.length;
      assert.equal((await post(panel, '/api/guess/show', { id: top().id })).status, 200);
      await post(panel, '/api/guess/show', { id: null });
      await s.idle();
      assert.equal(s.steps.length, count);

      await post(panel, '/api/guess/on', { on: false });
      await until('off', () => !panel.state().guessing.guesses.length);
      await post(panel, '/api/guess/on', { on: true });
      await until('on again', is('fill', 'Coupon'));
      await s.setMode('pause');
      await until('paused', () => !panel.state().guessing.guesses.length);
    });
  });
});
