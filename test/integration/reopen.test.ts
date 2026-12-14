// Reopen a saved test: replay it in a clean browser, continue recording, save it under the same name.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { chromium, type Page } from 'playwright';
import { startFixtureServer, type FixtureServer } from '../../src/fixtures/server';
import { openRecording } from '../../src/framework/saving';
import { runTests } from '../../src/framework/runner';
import { RecorderSession } from '../../src/recorder/session';
import { startPanel, type Panel } from '../../src/server/panel';
import { ROOT } from './helpers';

const VIEWPORT = { width: 1280, height: 800 };

describe('reopening a saved test', { timeout: 240000 }, () => {
  let site: FixtureServer;
  let root: string;
  before(async () => {
    site = await startFixtureServer(0);
    fs.mkdirSync(path.join(ROOT, '.tmp'), { recursive: true });
    root = fs.mkdtempSync(path.join(ROOT, '.tmp', 'reopen-'));
    fs.mkdirSync(path.join(root, 'tests', 'shop'), { recursive: true });
    const base = path.relative(root, path.join(ROOT, 'playwright.config')).replace(/\\/g, '/');
    fs.writeFileSync(path.join(root, 'playwright.config.ts'), `import base from '${base}';\nexport default { ...base, testDir:'./tests', outputDir:'./reports/artifacts', reporter:[['list'],['json',{outputFile:'./reports/results.json'}]] };`);
  });
  after(() => site.close());

  async function recorder(start: string, job: (s: RecorderSession, panel: Panel, post: (route: string, body?: object) => Promise<any>) => Promise<void>): Promise<void> {
    const session = await RecorderSession.launch({ url: site.url + start, viewport: VIEWPORT, headless: true, testIdAttr: 'data-testid', ui: true });
    let panel: Panel | undefined;
    try {
      panel = await startPanel(session, { frameworkRoot: root, module: 'shop', cwd: root, outDir: path.join(root, 'tests'), port: 0, overwrite: false, gen: { flowName: 'recorded flow', viewport: VIEWPORT, style: 'pom', keepSecrets: false, testIdAttr: 'data-testid' } });
      await session.start();
      const url = panel.url;
      await job(session, panel, async (route, body = {}) => (await fetch(new URL(route, url), { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })).json());
    } finally {
      await panel?.close();
      await session.close();
    }
  }
  const replayed = async (s: RecorderSession) => {
    while (s.replayState?.status === 'running' || s.busy) await new Promise((r) => setTimeout(r, 50));
    return s.replayState!;
  };
  async function save(s: RecorderSession, post: (route: string, body?: object) => Promise<any>, name: string): Promise<string> {
    await s.flushPending();
    assert.equal(s.lastError, null);
    await post('/api/options', { flowName: name });
    const r = await post('/api/save');
    assert.ok(r.entries, r.error);
    return r.state.framework.savedFile;
  }
  const cart = (p: Page) => p.evaluate(() => JSON.parse(localStorage.getItem('cart') ?? '[]') as number[]);

  it('replays a login, asks for the password, records more steps and updates the same files', async () => {
    let spec = '';
    await recorder('/', async (s, _panel, post) => {
      const page = s.pages[0];
      await page.getByPlaceholder('Username').fill('standard_user');
      await page.getByPlaceholder('Password').fill('secret_sauce');
      await page.getByRole('button', { name: 'Login' }).click();
      await page.waitForURL(/inventory/);
      await s.idle();
      await page.getByRole('listitem').filter({ hasText: 'Trail Backpack' }).getByRole('button').click();
      await s.idle();
      spec = await save(s, post, 'Buy a backpack');
    });
    const recorded = openRecording(root, 'shop', 'buy-a-backpack').recording.steps;

    // started on another page, with a cart that the saved test must not see
    await recorder('/inventory.html', async (s, panel, post) => {
      await s.pages[0].getByRole('listitem').filter({ hasText: 'Bike Light' }).getByRole('button').click();
      await s.idle();
      assert.equal(s.steps.length, 2);

      const opened = await post('/api/recordings/open', { name: 'buy-a-backpack' });
      assert.equal(opened.error, undefined);
      assert.deepEqual(s.steps.map((x) => x.id), recorded.map((x) => x.id));
      assert.equal(s.mode, 'pause');
      assert.equal(panel.gen.flowName, 'Buy a backpack');
      assert.equal(opened.framework.replay.status, 'ready');

      // the password is never saved, so the replay has to stop there
      await post('/api/replay', { action: 'start' });
      const stopped = await replayed(s);
      assert.equal(stopped.status, 'stopped');
      const secret = s.steps.find((x) => x.secret)!;
      const envName = /TEST_\w+/.exec(stopped.message!)![0];
      assert.match(fs.readFileSync(spec, 'utf8') + panel.files().map((f) => f.content).join(), new RegExp(`process\\.env\\.${envName}\\b|\\$env:${envName}\\b`));
      await post(`/api/step/${secret.id}`, { value: 'secret_sauce' });
      assert.doesNotMatch(JSON.stringify(panel.state()), /secret_sauce/);
      await post('/api/replay', { action: 'start' });
      const done = await replayed(s);
      assert.deepEqual([done.status, done.message, done.done], ['done', null, recorded.length]);
      assert.deepEqual(s.steps.map((x) => x.kind), recorded.map((x) => x.kind), 'the replay itself must record nothing');
      assert.deepEqual(s.steps.map((x) => x.popup), recorded.map((x) => x.popup));

      const page = s.currentPage()!;
      assert.match(page.url(), /inventory/);
      assert.deepEqual(await cart(page), [4], 'a clean browser, and the backpack added exactly once');
      assert.equal(s.mode, 'record');
      await page.getByRole('link', { name: 'Cart' }).click();
      await page.waitForURL(/cart/);
      await s.idle();
      assert.equal(s.steps.length, recorded.length + 1);
      assert.equal(new Set(s.steps.map((x) => x.id)).size, s.steps.length, 'step ids stay unique');
      assert.equal(await save(s, post, 'Buy a backpack'), spec);
    });

    const updated = openRecording(root, 'shop', 'buy-a-backpack');
    assert.equal(updated.recording.steps.length, recorded.length + 1);
    assert.deepEqual(fs.readdirSync(path.join(root, 'tests', 'shop')), ['buy-a-backpack']);
    const everything = fs.readdirSync(root, { recursive: true, encoding: 'utf8' }).map((f) => path.join(root, f)).filter((f) => fs.statSync(f).isFile()).map((f) => fs.readFileSync(f, 'utf8')).join('\n');
    assert.doesNotMatch(everything, /secret_sauce/, 'the password reached no file, backups included');
    const env = /TEST_\w*PASSWORD\w*/.exec(fs.readFileSync(spec, 'utf8'))![0];
    process.env[env] = 'secret_sauce';
    try {
      const run = await runTests(root, { file: spec });
      assert.equal(run.code, 0, run.output);
    } finally {
      delete process.env[env];
    }
  });

  it('replays popups and frames without changing the recording', async () => {
    for (const [start, name, drive] of [
      ['/popup.html', 'Open help', async (s: RecorderSession) => { await s.pages[0].getByRole('link').or(s.pages[0].getByRole('button')).first().click(); }],
      ['/frames.html', 'Use a frame', async (s: RecorderSession) => { await s.pages[0].frameLocator('iframe').first().getByRole('button').first().click(); }],
    ] as const) {
      await recorder(start, async (s, _p, post) => {
        await drive(s);
        await s.idle();
        assert.equal(s.steps.length, 2, name);
        await save(s, post, name);
      });
      await recorder('/', async (s, _p, post) => {
        const saved = openRecording(root, 'shop', name.toLowerCase().replace(/ /g, '-')).recording.steps;
        await post('/api/recordings/open', { name: name.toLowerCase().replace(/ /g, '-') });
        await post('/api/replay');
        const state = await replayed(s);
        assert.deepEqual([state.status, state.message], ['done', null], name);
        assert.deepEqual(s.steps, saved, name);
        assert.equal(s.pages.filter((p) => !p.isClosed()).length, saved.some((x) => x.popup) ? 2 : 1, name);
      });
    }
  });

  it('stops at a step that no longer works; the user can do it by hand or change the step', async () => {
    await recorder('/inventory.html', async (s, _p, post) => {
      for (const item of ['Bike Light', 'Red Hoodie']) {
        await s.pages[0].getByRole('listitem').filter({ hasText: item }).getByRole('button').click();
        await s.idle();
      }
      await save(s, post, 'Two items');
    });
    site.setMutation('text'); // "Add to cart" became "Add to bag"
    try {
      await recorder('/', async (s, _p, post) => {
        await post('/api/recordings/open', { name: 'two-items' });
        await post('/api/replay');
        const stopped = await replayed(s);
        assert.equal(stopped.status, 'stopped');
        assert.match(stopped.message!, /^Step 2: /);
        assert.equal(stopped.done, 1);
        const page = s.currentPage()!;
        await page.getByRole('listitem').filter({ hasText: 'Bike Light' }).getByRole('button').click(); // by hand, not recorded
        await page.waitForFunction(() => localStorage.getItem('cart') === '[0]');
        assert.equal(s.steps.length, 3);
        s.deleteStep(s.steps[2].id);
        await post('/api/replay', { action: 'skip' });
        assert.equal((await replayed(s)).status, 'done');
        assert.deepEqual(await cart(page), [0]);
      });
    } finally {
      site.setMutation('none');
    }
  });

  it('works from the panel page and refuses changes while a replay runs', async () => {
    await recorder('/inventory.html', async (s, _p, post) => {
      await s.pages[0].getByRole('listitem').filter({ hasText: 'Bike Light' }).getByRole('button').click();
      await s.idle();
      await save(s, post, 'From the panel');
    });
    await recorder('/inventory.html', async (s, panel, post) => {
      const browser = await chromium.launch({ headless: true });
      try {
        const ui = await browser.newPage();
        const dialogs: string[] = [];
        ui.on('dialog', (d) => { dialogs.push(d.message()); void d.accept(); });
        const errors: string[] = [];
        ui.on('pageerror', (e) => errors.push(e.message));
        await ui.goto(panel.url);
        await ui.locator('#savedTests').selectOption('from-the-panel');
        await ui.getByRole('button', { name: 'Open', exact: true }).click();
        await ui.locator('#replayText').filter({ hasText: 'Opened for editing' }).waitFor();
        assert.equal(await ui.locator('#flowName').inputValue(), 'From the panel');
        assert.equal(await ui.locator('#steps .card').count(), 2);

        await ui.getByRole('button', { name: 'Replay steps in browser' }).click();
        if (s.replayState?.status === 'running') assert.match((await post('/api/clear')).error ?? '', /being replayed/);
        await ui.locator('#replayText').filter({ hasText: 'Replay finished' }).waitFor();
        assert.equal(s.steps.length, 2);

        const spec = path.join(root, 'tests', 'shop', 'from-the-panel', 'specs', 'from-the-panel.spec.ts');
        fs.appendFileSync(spec, '// my own change\n');
        await ui.locator('#steps .card input.note').last().fill('a changed note');
        await ui.locator('#flowName').focus();
        await ui.getByRole('button', { name: 'Save files', exact: true }).click();
        await ui.locator('#toast').filter({ hasText: 'Saved' }).waitFor();
        assert.match(dialogs.join('\n'), /You edited these files by hand[\s\S]*from-the-panel\.spec\.ts/);
        assert.doesNotMatch(fs.readFileSync(spec, 'utf8'), /my own change/);
        assert.equal(openRecording(root, 'shop', 'from-the-panel').recording.steps[1].comment, 'a changed note');
        assert.deepEqual(errors, []);
      } finally {
        await browser.close();
      }
    });
  });
});
