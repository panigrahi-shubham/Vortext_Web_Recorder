// "Suggest better locator" in the real recorder panel, on a local page, with fake providers.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { chromium, type Browser } from 'playwright';
import type { LocatorProvider, SuggestContext } from '../../src/locator-ai/types';
import { RecorderSession } from '../../src/recorder/session';
import { startPanel, type Panel } from '../../src/server/panel';
import { ROOT } from './helpers';

const VIEWPORT = { width: 1280, height: 800 };
const PAGE = `<!doctype html><title>Shop</title><h1>Shop</h1>
<label>Card number <input id="card"></label>
<button onclick="this.textContent='Saved'" aria-label="Save order">Save</button>
<div class="tools">
  <div class="css-1x9z" aria-controls="filters" onclick="this.dataset.n=1" style="width:30px;height:30px;background:#ccc"></div>
  <div class="css-1x9z" aria-controls="sorting" onclick="this.dataset.n=1" style="width:30px;height:30px;background:#aaa"></div>
  <p>Mail asha@example.com or call 98765 43210. Offer 4111 for you</p>
</div><a href="/other?session=abc123">Next page</a>`;

describe('suggest better locator', { timeout: 120000 }, () => {
  let site: http.Server;
  let url = '';
  let session: RecorderSession;
  let panel: Panel;
  let browser: Browser;
  let reply: (signal: AbortSignal) => Promise<string> = async () => '{"locators":[]}';
  const sent: SuggestContext[] = [];
  const provider: LocatorProvider = { name: 'Fake AI', isAvailable: async () => ({ ok: true }), suggest: async (c, signal) => (sent.push(c), reply(signal)) };
  const post = async (route: string, body = {}): Promise<any> => (await fetch(new URL(route, panel.url), { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })).json();
  const says = (...locators: object[]) => { reply = async () => JSON.stringify({ locators }); };
  const css = (value: string) => ({ strategy: 'css', value, name: null, reason: 'It says what the button opens.' });
  const suggest = (i: number) => post(`/api/step/${session.steps[i].id}/suggest-locator`);

  before(async () => {
    site = http.createServer((req, res) => { res.setHeader('content-type', 'text/html'); res.end(req.url === '/' ? PAGE : '<!doctype html><h1>Other</h1>'); });
    await new Promise<void>((r) => site.listen(0, '127.0.0.1', r));
    url = `http://127.0.0.1:${(site.address() as AddressInfo).port}`;
    const root = path.join(ROOT, '.tmp', 'suggest-locator');
    fs.rmSync(root, { recursive: true, force: true });
    fs.mkdirSync(path.join(root, 'tests', 'shop'), { recursive: true });
    session = await RecorderSession.launch({ url: url + '/', viewport: VIEWPORT, headless: true, testIdAttr: 'data-testid', ui: false });
    panel = await startPanel(session, { frameworkRoot: root, module: 'shop', cwd: root, outDir: path.join(root, 'tests'), port: 0, overwrite: false, locatorProviders: [provider], gen: { flowName: 'x', style: 'pom', viewport: VIEWPORT } as never });
    await session.start();
    const page = session.pages[0];
    await page.getByLabel('Card number').fill('4111');
    await page.getByRole('button', { name: 'Save order' }).click();
    await session.idle();
    await page.locator('[aria-controls=sorting]').click();
    await session.idle();
    assert.deepEqual(session.steps.map((s) => s.kind), ['goto', 'fill', 'click', 'click']);
    browser = await chromium.launch();
  });
  after(async () => {
    await browser?.close();
    await panel?.close();
    await session?.close();
    site?.close();
  });

  it('uses the rules, without the AI, for a button with a name', async () => {
    const r = await suggest(2);
    assert.equal(r.locators[0].code, "page.getByRole('button', { name: 'Save order' })");
    assert.deepEqual([r.warning, r.source, sent.length], [null, 'rules', 0]);
  });

  it('sends a small, masked picture, and accepts only a locator for the recorded element', async () => {
    const before = JSON.stringify(session.steps[3]);
    says(css('[aria-controls="sorting"]'), css('[aria-controls="filters"]'), css('.tools div'), css('.nothing'), css('.css-1x9z:nth-child(2)'), { strategy: 'role', value: 'sortbutton', name: null, reason: '' });
    const r = await suggest(3);
    assert.equal(r.locators[0].code, `page.locator('[aria-controls="sorting"]')`);
    assert.equal(r.locators[0].source, 'Fake AI');
    assert.deepEqual(r.notes.map((n: string) => n.replace(/^.*, it /, '')), ['matches a different element.', 'matches 2 elements.', 'matches nothing on the page.', 'uses "css-1x9z", which looks generated.', 'is not a known role.']);
    const data = JSON.stringify(sent.at(-1));
    assert.match(data, /aria-controls":"sorting/);
    assert.match(data, /\[email\] or call \[phone\]\. Offer \[input\]/);
    assert.doesNotMatch(data, /asha|98765|4111|abc123|Card number/, 'nothing private, and nothing from further away');
    assert.equal(JSON.stringify(session.steps[3]), before, 'looking changes nothing');
  });

  it('works in the panel: suggest, use it, and the generated test follows', async () => {
    says(css('[aria-controls="sorting"]'));
    const ui = await browser.newPage();
    await ui.goto(panel.url);
    const card = ui.locator('.card').last();
    const old = session.steps[3].target!.code;
    await card.getByRole('button', { name: 'Suggest better locator' }).click();
    await card.getByText('Suggested by Fake AI').waitFor();
    if (process.env.SHOT) await ui.screenshot({ path: process.env.SHOT, fullPage: true });
    await card.getByRole('button', { name: 'Use this' }).first().click();
    await card.getByText('In use').waitFor();
    assert.equal(session.steps[3].target!.code, `page.locator('[aria-controls="sorting"]')`);
    assert.ok(old !== session.steps[3].target!.code);
    assert.match(panel.files().map((f) => f.content).join('\n'), /aria-controls="sorting"/);

    // cancel
    let stopped = false;
    reply = (signal) => new Promise((_, no) => signal.addEventListener('abort', () => { stopped = true; no(signal.reason); }));
    await card.getByRole('button', { name: 'Suggest better locator' }).click();
    await card.getByRole('button', { name: 'Cancel' }).click();
    await card.getByText('Cancelled. The locator was not changed.').waitFor();
    assert.ok(stopped);
    assert.equal((await post(`/api/step/${session.steps[3].id}/use-locator`, { index: 9 })).error, 'Choose "Suggest better locator" again for this step.');
    await ui.close();
  });

  it('all providers failing: keeps the locator and warns', async () => {
    reply = async () => 'I cannot help';
    const r = await suggest(3);
    assert.match(r.warning, /No AI provider found a better locator/);
    assert.match(r.notes[0], /not JSON/);
  });

  it('after leaving the page it asks to go back, and finds the element again there', async () => {
    const page = session.pages[0];
    await page.goto(url + '/other');
    assert.match((await suggest(2)).error, /recorded on \/\. Open that page/);
    await page.goto(url + '/');
    assert.equal((await suggest(2)).locators[0].code, "page.getByRole('button', { name: 'Save order' })");
    await page.evaluate("document.querySelector('[aria-label]').remove()");
    assert.match((await suggest(2)).error, /not on the page now/);
  });
});
