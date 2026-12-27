// Playwright 1.66 features: files dropped on an upload area, and a video of a failed run.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { chromium, type Locator } from 'playwright';
import { startFixtureServer, type FixtureServer } from '../../src/fixtures/server';
import { initProject } from '../../src/framework/init';
import { openRecording } from '../../src/framework/saving';
import { runTests } from '../../src/framework/runner';
import { RecorderSession } from '../../src/recorder/session';
import { startPanel } from '../../src/server/panel';
import { ROOT } from './helpers';

const VIEWPORT = { width: 1280, height: 720 };

/** Drops files the way a person does: real browser events, not events made by a script. */
async function dropFiles(target: Locator, files: string[]): Promise<void> {
  const box = (await target.boundingBox())!;
  const cdp = await target.page().context().newCDPSession(target.page());
  const at = { x: box.x + box.width / 2, y: box.y + box.height / 2, data: { items: [], files, dragOperationsMask: 1 } };
  for (const type of ['dragEnter', 'dragOver', 'drop'] as const) await cdp.send('Input.dispatchDragEvent', { type, ...at });
  await cdp.detach();
}

describe('dropped files and failure videos', { timeout: 180000 }, () => {
  let site: FixtureServer;
  let root: string;
  before(async () => {
    site = await startFixtureServer(0);
    fs.mkdirSync(path.join(ROOT, '.tmp'), { recursive: true });
    root = fs.mkdtempSync(path.join(ROOT, '.tmp', 'drop-'));
    initProject(root);
  });
  after(async () => { await site.close(); fs.rmSync(root, { recursive: true, force: true }); });

  const panelFor = (s: RecorderSession, flowName: string) => startPanel(s, { frameworkRoot: root, module: 'my-product', cwd: root, outDir: path.join(root, 'tests'), port: 0, overwrite: false, gen: { flowName, viewport: VIEWPORT, style: 'pom', keepSecrets: false } });

  it('records dropped files once, runs the saved test, replays it, and films a failure', async () => {
    const files = ['plan.txt', 'notes.txt'].map((name) => path.join(root, name));
    files.forEach((f) => fs.writeFileSync(f, 'hello'));
    const s = await RecorderSession.launch({ url: site.url + '/drop.html', viewport: VIEWPORT, headless: true, testIdAttr: 'data-testid', ui: true });
    const panel = await panelFor(s, 'recorded flow');
    const browser = await chromium.launch({ headless: true });
    try {
      await s.start();
      const page = s.pages[0];
      await dropFiles(page.getByText('Drop papers here'), files);
      await page.getByText('Papers: plan.txt and notes.txt').waitFor();
      await s.idle();
      await dropFiles(page.getByText('Drop photos here'), [files[0]]);
      await page.getByText('Photo: plan.txt').waitFor();
      await s.idle();
      assert.equal(s.lastError, null);
      const drops = s.steps.slice(1);
      assert.deepEqual(drops.map((x) => [x.kind, x.dropped, x.files]), [['upload', true, ['plan.txt', 'notes.txt']], ['upload', true, ['plan.txt']]]);
      assert.match(drops[0].target!.code, /getByRole\('group', \{ name: 'Papers'/, 'the upload area, not the text inside it');
      assert.match(drops[1].target!.code, /Drop photos here/, 'one listener for the page: the element under the pointer');

      const ui = await browser.newPage({ viewport: { width: 1200, height: 800 } });
      const errors: string[] = [];
      ui.setDefaultTimeout(10000);
      ui.on('pageerror', (e) => errors.push(e.message));
      await ui.goto(panel.url);
      await ui.getByText('Drop plan.txt, notes.txt on').first().waitFor();
      await ui.locator('#flowName').fill('Send files');
      await ui.locator('#flowName').press('Tab');
      await ui.getByRole('button', { name: 'Save files', exact: true }).click();
      await ui.locator('#savedPath').filter({ hasText: 'send-files.spec.ts' }).waitFor();
      const saved = panel.state().framework!.savedFile!;
      const flow = path.dirname(path.dirname(saved));
      const code = fs.readdirSync(path.join(flow, 'pages')).map((f) => fs.readFileSync(path.join(flow, 'pages', f), 'utf8')).join('\n');
      assert.match(code, /\.drop\(\{ files: \w+ \}\); \/\/ TODO: point to a real file/);
      assert.doesNotMatch(code, /setInputFiles/);
      const run = await runTests(root, { file: saved });
      assert.equal(run.code, 0, run.output);

      // the same steps again in a clean browser
      const again = await RecorderSession.launch({ url: site.url + '/drop.html', viewport: VIEWPORT, headless: true, testIdAttr: 'data-testid', ui: true });
      const second = await panelFor(again, 'x');
      try {
        await again.start();
        const post = async (route: string, body: object = {}) => (await fetch(new URL(route, second.url), { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })).json() as Promise<any>;
        assert.equal(openRecording(root, 'my-product', 'send-files').recording.steps[1].dropped, true);
        await post('/api/recordings/open', { name: 'send-files' });
        await post('/api/replay');
        while (again.replayState?.status === 'running' || again.busy) await new Promise((r) => setTimeout(r, 50));
        assert.equal(again.replayState?.status, 'done', JSON.stringify(again.replayState));
        assert.match(await again.pages[0].locator('#log').innerText(), /Photo: plan\.txt/);
        assert.equal(again.steps.length, 3, 'the replay records nothing');
      } finally { await second.close(); await again.close(); }

      // a failed run with the box ticked
      fs.writeFileSync(saved, `import { expect, test } from '@playwright/test';\ntest('send', async ({ page }) => {\n  // 1. Open the page\n  await page.goto('${site.url}/drop.html');\n  // 2. Look for the thanks\n  await expect(page.getByText('Thanks')).toBeVisible({ timeout: 700 });\n});`);
      await ui.getByLabel('Video if it fails').check();
      await ui.getByRole('button', { name: 'Run saved test' }).click();
      const link = ui.getByRole('link', { name: 'Watch the video' });
      await link.waitFor({ timeout: 60000 });
      const video = await fetch(new URL((await link.getAttribute('href'))!, panel.url));
      assert.equal(video.headers.get('content-type'), 'video/webm');
      const bytes = Buffer.from(await video.arrayBuffer());
      assert.ok(bytes.length > 1000);
      if (process.env.KEEP_SHOTS) { fs.writeFileSync(process.env.KEEP_SHOTS + '/v.webm', bytes); await ui.screenshot({ path: process.env.KEEP_SHOTS + '/why.png' }); }
      assert.match(panel.state().framework!.run.why![0].report, /Please attach\n- .+\.png\n- .+\.webm/);
      assert.equal((await fetch(new URL('/api/run/video?test=7', panel.url))).status, 404);
      await ui.reload();
      assert.ok(await ui.getByLabel('Video if it fails').isChecked(), 'the choice is remembered');
      assert.deepEqual(errors, []);
    } finally { await browser.close(); await panel.close(); await s.close(); }
  });

  it('films only when asked, never prints typed text, and says when the project settings are too old', async () => {
    const config = path.join(root, 'playwright.config.ts');
    const text = fs.readFileSync(config, 'utf8');
    assert.match(text, /title: 'display: none'/, "Playwright's captions show typed passwords");
    const spec = path.join(root, 'tests/my-product/fails.spec.ts');
    fs.writeFileSync(spec, "import { expect, test } from '@playwright/test';\ntest('no', async ({ page }) => { await expect(page.locator('b')).toBeVisible({ timeout: 300 }); });");
    const plain = await runTests(root, { file: spec });
    assert.equal(plain.code, 1);
    assert.equal(plain.why![0].video, undefined);
    fs.writeFileSync(config, text.replaceAll('VORTEX_VIDEO', 'SOMETHING_ELSE'));
    try { await assert.rejects(runTests(root, { file: spec, video: true }), /older version and cannot record videos/); }
    finally { fs.writeFileSync(config, text); }
  });
});
