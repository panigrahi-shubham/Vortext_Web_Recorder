import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { chromium } from 'playwright';
import { initProject } from '../../src/framework/init';
import { runDirectory } from '../../src/framework/history';
import { runTests } from '../../src/framework/runner';
import type { Why } from '../../src/framework/why';
import { startPanel } from '../../src/server/panel';
import type { RecorderSession } from '../../src/recorder/session';

const ROOT = path.resolve(__dirname, '../..');
const SECRET = 'hunter2-very-secret';

/** A small shop with one fault behind each button. `other` is another company's server. */
const page = (other: string) => `<!doctype html><title>Shop</title>
<button id="pay">Pay</button><button id="save">Save</button><button id="next">Next</button><button id="ad">Load ad</button><button id="account">Account</button>
<button>Twin</button><button>Twin</button><button disabled>Send</button><p id="note">Note</p>
<div style="position:relative;width:100px;height:40px"><button style="position:absolute;inset:0">Under</button><div class="popup" style="position:absolute;inset:0;background:#fff">Cookies?</div></div>
<ul><li>1</li><li>2</li></ul><div id="out"></div>
<script>
pay.onclick = async () => { const r = await fetch('/api/pay?token=${SECRET}', { method: 'POST' }); if (r.ok) out.textContent = 'Paid'; };
save.onclick = () => { undefined.total(); };
next.onclick = () => { out.textContent = 'Next page'; };
ad.onclick = () => { fetch('${other}/ad').catch(() => {}); };
account.onclick = () => { location.href = '/login?from=shop'; };
</script>`;

const CASES: [name: string, kind: string, body: string][] = [
  ['server', 'server-error', "await page.getByRole('button',{name:'Pay'}).click(); await expect(page.getByText('Paid')).toBeVisible(T);"],
  ['script', 'page-error', "await page.getByRole('button',{name:'Save'}).click(); await expect(page.locator('#out')).toHaveText('Saved',T);"],
  ['earlier', 'not-found', "await page.getByRole('button',{name:'Pay'}).click(); await page.waitForLoadState('networkidle'); await page.getByRole('button',{name:'Next'}).click(); await expect(page.getByText('Thanks')).toBeVisible(T);"],
  ['advert', 'not-found', "await page.getByRole('button',{name:'Load ad'}).click(); await expect(page.getByText('Thanks')).toBeVisible(T);"],
  ['login', 'signed-out', "await page.getByRole('button',{name:'Account'}).click(); await expect(page).toHaveURL(/\\/account$/,T);"],
  ['twins', 'ambiguous', "await page.getByRole('button',{name:'Twin'}).click(T);"],
  ['disabled', 'disabled', "await page.getByRole('button',{name:'Send'}).click(T);"],
  ['covered', 'covered', "await page.getByRole('button',{name:'Under'}).click(T);"],
  ['stays', 'different', "await expect(page.getByText('Note')).toBeHidden(T);"],
  ['count', 'different', "await expect(page.getByRole('listitem')).toHaveCount(3,T);"],
  ['gone', 'not-found', "await page.getByRole('button',{name:'Removed'}).click(T);"],
  ['refused', 'site-unreachable', "await page.goto('http://127.0.0.1:9/');"],
];

describe('why it failed', { timeout: 180000 }, () => {
  let root = '';
  let site: http.Server;
  let advert: http.Server;
  let base = '';
  const spec = (name: string) => path.join(root, 'tests/my-product', `${name}.spec.ts`);

  before(async () => {
    fs.mkdirSync(path.join(ROOT, '.tmp'), { recursive: true });
    root = fs.mkdtempSync(path.join(ROOT, '.tmp', 'why-'));
    initProject(root);
    advert = http.createServer((_q, r) => { r.writeHead(503, { 'access-control-allow-origin': '*' }); r.end(); });
    await new Promise<void>((done) => advert.listen(0, '127.0.0.1', done));
    // another host name, so it counts as another company
    const other = `http://localhost:${(advert.address() as AddressInfo).port}`;
    site = http.createServer((q, r) => {
      if (q.url!.startsWith('/api/pay')) { r.writeHead(500); return r.end('{}'); }
      r.writeHead(200, { 'content-type': 'text/html' });
      r.end(page(other));
    });
    await new Promise<void>((done) => site.listen(0, '127.0.0.1', done));
    base = `http://127.0.0.1:${(site.address() as AddressInfo).port}/`;
  });
  after(() => {
    site?.closeAllConnections(); site?.close(); advert?.closeAllConnections(); advert?.close();
    fs.rmSync(root, { recursive: true, force: true });
  });

  it('explains real Playwright failures', async () => {
    fs.writeFileSync(spec('faults'), `import { expect, test } from '@playwright/test';\nconst T = { timeout: 700 };\n` + CASES.map(([name, , body]) =>
      `test('${name}', async ({ page }) => {\n  // 1. Open the shop\n  await page.goto('${base}');\n  // 2. Try ${name}\n  ${body}\n});`).join('\n'));
    const run = await runTests(root, {});
    assert.equal(run.code, 1);
    const why = new Map(run.why!.map((w) => [w.test, w]));
    assert.deepEqual(Object.fromEntries(CASES.map(([name]) => [name, why.get(name)?.kind])), Object.fromEntries(CASES.map(([name, kind]) => [name, kind])));

    const server = why.get('server')!;
    assert.deepEqual(server.steps, ['1. Open the shop', '2. Try server']);
    assert.deepEqual(server.site, [`POST ${base}api/pay answered 500 Internal Server Error`]);
    assert.equal(server.symptom, 'Text "Paid" was not on the page');
    assert.match(server.browser!, /^chromium \d+$/);
    // seen, but not blamed
    assert.match(why.get('earlier')!.site[0], /answered 500/);
    assert.match(why.get('advert')!.site[0], /answered 503/);
    assert.match(why.get('script')!.site[0], /JavaScript error: TypeError/);
    assert.match(why.get('count')!.title, /2 instead of 3/);

    const saved = path.join(runDirectory(root, run.runId!), 'bug-report-1.txt');
    assert.equal(fs.readFileSync(saved, 'utf8'), run.why![0].report);
    const all = JSON.stringify(run.why);
    assert.ok(!all.includes(SECRET), 'addresses are written without their query');
    assert.ok(!run.why![0].report.includes('trace.zip'), 'a trace holds cookies and typed text');
    assert.ok(fs.existsSync(path.join(root, server.screenshot!)));
  });

  it('hides secrets, keeps working without a trace, and says nothing after a pass', async () => {
    fs.rmSync(spec('faults'));
    fs.writeFileSync(spec('secret'), `import { expect, test } from '@playwright/test';\ntest.use({ trace: 'off' });\ntest('secret', async ({ page }) => {\n  // 1. Check\n  await page.setContent('<p>${SECRET}</p><i>typed-while-recording</i>');\n  await expect(page.locator('body')).toHaveText('x', { timeout: 200 });\n});`);
    process.env.SHOP_PASSWORD = SECRET;
    try {
      const failed = await runTests(root, {}, undefined, ['typed-while-recording']);
      assert.equal(failed.why![0].kind, 'different');
      const kept = fs.readFileSync(path.join(runDirectory(root, failed.runId!), 'why.json'), 'utf8') + JSON.stringify(failed.why);
      assert.ok(!kept.includes(SECRET) && !kept.includes('typed-while-recording'));
    } finally { delete process.env.SHOP_PASSWORD; }
    // results written elsewhere by the project's own configuration: the console text still helps
    const config = path.join(root, 'playwright.config.ts');
    const original = fs.readFileSync(config, 'utf8');
    fs.writeFileSync(config, "import { defineConfig } from '@playwright/test';\nexport default defineConfig({ testDir: './tests', reporter: 'list' });");
    assert.equal((await runTests(root, {})).why![0].kind, 'different');
    fs.writeFileSync(config, original);
    fs.writeFileSync(spec('secret'), "import { expect, test } from '@playwright/test';\ntest('fine', () => { expect(1).toBe(1); });");
    assert.equal((await runTests(root, {})).why, undefined);
  });

  it('shows the cause in the panel and copies the bug report', async () => {
    const at = { url: base, title: '', heading: null, tab: 0 };
    const common = { page: at, target: null, preAssert: false, clickStyle: 'locator', suggestions: [], warnings: [], createdAt: 0 };
    const session = Object.assign(new EventEmitter(), { steps: [{ ...common, id: 's1', kind: 'goto', value: base }, { ...common, id: 's2', kind: 'assert', assertion: { type: 'urlMatches', expected: 'shop', regex: true, target: null } }], currentPage: () => null, flushPending: async () => {}, pages: [], mode: 'record', busy: false, lastError: null, lastSettle: null, defaultClickStyle: 'locator' }) as unknown as RecorderSession;
    const panel = await startPanel(session, { frameworkRoot: root, module: 'my-product', cwd: root, outDir: path.join(root, 'tests'), port: 0, overwrite: false, gen: { flowName: 'pay', viewport: { width: 1280, height: 720 }, style: 'flat', keepSecrets: false } });
    const browser = await chromium.launch({ headless: true });
    try {
      const context = await browser.newContext({ viewport: { width: 1100, height: 760 }, permissions: ['clipboard-read', 'clipboard-write'] });
      const ui = await context.newPage();
      const errors: string[] = [];
      ui.setDefaultTimeout(10000);
      ui.on('pageerror', (e) => errors.push(e.message));
      await ui.goto(panel.url);
      await ui.getByRole('button', { name: 'Save files', exact: true }).click();
      await ui.locator('#savedPath').filter({ hasText: 'pay.spec.ts' }).waitFor();
      const file = panel.state().framework!.savedFile!;
      const [, , body] = CASES[0];
      fs.writeFileSync(file, `import { expect, test } from '@playwright/test';\nconst T = { timeout: 700 };\ntest('pay', async ({ page }) => {\n  // 1. Open the shop\n  await page.goto('${base}');\n  // 2. Click button "Pay"\n  ${body}\n});`);
      await ui.getByRole('button', { name: 'Run saved test', exact: true }).click();
      await ui.getByRole('heading', { name: "The website's server returned an error (500)" }).waitFor();
      assert.equal(await ui.locator('#runDetails').evaluate((d) => (d as HTMLDetailsElement).open), false);
      await ui.waitForFunction(() => (document.querySelector('#why img') as HTMLImageElement).naturalWidth > 0);
      if (process.env.WHY_SHOT) await ui.screenshot({ path: process.env.WHY_SHOT });
      await ui.getByRole('button', { name: 'Copy bug report' }).click();
      await ui.locator('#toast').filter({ hasText: 'Bug report copied' }).waitFor();
      const copied = await ui.evaluate(() => navigator.clipboard.readText());
      assert.equal(copied.replace(/\r\n/g, '\n'), panel.state().framework!.run.why![0].report);
      assert.match(copied, /2\. Click button "Pay" {3}<-- failed here/);
      for (const bad of ['7', '-1', '../../etc/passwd', '']) assert.equal((await fetch(new URL(`/api/run/screenshot?test=${bad}`, panel.url))).status, bad === '' ? 200 : 404, bad);
      // a passing run clears the explanation
      fs.writeFileSync(file, "import { expect, test } from '@playwright/test';\ntest('fine', () => { expect(1).toBe(1); });");
      await ui.getByRole('button', { name: 'Run saved test', exact: true }).click();
      await ui.locator('#runTitle').filter({ hasText: 'Test passed' }).waitFor();
      assert.equal(await ui.locator('#why').isVisible(), false);
      assert.deepEqual(errors, []);
      assert.ok((await runTests(root, { file: path.relative(root, file) })).code === 0);
    } finally { await browser.close(); await panel.close(); }
  });
});
