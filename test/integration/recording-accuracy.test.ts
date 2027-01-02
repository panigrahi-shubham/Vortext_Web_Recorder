// What is recorded must match what the user did: no repeated clicks, no lost keys or
// modifiers, no hidden redirects, and no secrets outside the recorder process.
import assert from 'node:assert/strict';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { after, before, describe, it } from 'node:test';
import type { Page } from 'playwright';
import { generate } from '../../src/codegen/index';
import { RecorderSession } from '../../src/recorder/session';
import { startPanel } from '../../src/server/panel';
import type { GenerateOptions } from '../../src/types';
import { allCode, makeProject, runPlaywright, typecheck } from './helpers';

const VIEWPORT = { width: 1280, height: 800 };
const HTML = `<!doctype html><title>Accuracy</title><h1>Cart</h1>
<table>
  <tr><td>Apple</td><td><input type="number" aria-label="Qty" oninput="sum()"></td></tr>
  <tr><td>Mango</td><td><input type="number" aria-label="Qty" oninput="sum()"></td></tr>
</table><p role="status" id="sum"></p>
<label>Email <input name="email"></label>
<label>Password <input id="pw" name="pw" type="password"></label><button type="button" onclick="pw.type='text'">Show</button>
<label>Login password <input name="loginPassword" type="text"></label>
<label>CVV <input name="f1"></label>
<label>Card number <input name="cardNumber"></label>
<label>Pin code <input name="pincode"></label>
<button type="button" onclick="document.getElementById('picked').textContent='ctrl ' + event.ctrlKey + ' shift ' + event.shiftKey">Pick row</button><p id="picked"></p>
<a href="/slow">Pay now</a>
<button type="button" onclick="this.disabled = true; setTimeout(() => location.href = '/done', 2500)">Pay later</button>
<label>City <input id="city" role="combobox" aria-expanded="false" aria-controls="cities" autocomplete="off"></label>
<ul id="cities" role="listbox" hidden><li role="option">Delhi</li><li role="option">Mumbai</li><li role="option">Pune</li></ul><p id="chosen"></p>
<script>
  function sum() { document.getElementById('sum').textContent = [...document.querySelectorAll('[type=number]')].map(i => i.value || '-').join(' and '); }
  var at = -1, list = document.getElementById('cities'), city = document.getElementById('city');
  city.addEventListener('input', () => { at = -1; setTimeout(() => list.hidden = false, 150); });
  city.addEventListener('keydown', (e) => {
    if (list.hidden) return;
    if (e.key === 'ArrowDown') at++;
    if (e.key === 'Enter') { document.getElementById('chosen').textContent = 'Going to ' + (list.children[at] || { textContent: 'nowhere' }).textContent; list.hidden = true; }
  });
</script>`;

const gen = (over: Partial<GenerateOptions> = {}): GenerateOptions => ({ flowName: 'accuracy', viewport: VIEWPORT, style: 'pom', keepSecrets: false, ...over });

describe('recording accuracy', () => {
  let server: http.Server;
  let url: string;
  let slowHits = 0;
  before(async () => {
    server = http.createServer((req, res) => {
      res.setHeader('content-type', 'text/html');
      if (req.url === '/slow') {
        slowHits++;
        setTimeout(() => res.end('<title>Paid</title><h1>Paid</h1>'), 6500);
      } else if (req.url === '/done') res.end('<title>Done</title><h1>Done</h1>');
      else res.end(HTML);
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  after(() => {
    server.closeAllConnections();
    server.close();
  });

  async function record(drive: (s: RecorderSession, page: Page) => Promise<void>): Promise<RecorderSession> {
    const s = await RecorderSession.launch({ url: url + '/', viewport: VIEWPORT, headless: true, testIdAttr: 'data-testid' });
    try {
      await s.start();
      await drive(s, s.pages[0]);
      await s.flushPending();
      assert.equal(s.lastError, null);
      return s;
    } finally {
      await s.close();
    }
  }
  const kinds = (s: RecorderSession) => s.steps.slice(1).map((x) => x.kind + (x.kind === 'press' || x.kind === 'fill' ? ':' + x.value : ''));
  /** The generated test must reach the same result as the recording, not just run without errors. */
  function addTextCheck(s: RecorderSession, selector: string, expected: string): void {
    const target = { ...structuredClone(s.steps[1].target!), kind: 'css' as const, anchor: null, name: '', role: null, chain: { frames: [], parts: [{ kind: 'css' as const, selector }] } };
    s.steps.push({ ...structuredClone(s.steps[0]), id: 'check', kind: 'assert', value: undefined, assertion: { type: 'textEquals', expected, target } });
  }
  async function runs(name: string, s: RecorderSession): Promise<string> {
    const { files } = generate(s.steps, gen({ flowName: name, baseURL: url }));
    const { dir, outDir } = makeProject('accuracy-' + name, files);
    const tc = await typecheck(outDir);
    assert.equal(tc.code, 0, tc.output);
    const r = await runPlaywright(dir, { TPHUB_BASE_URL: url });
    assert.equal(r.code, 0, r.output + '\n' + allCode(files));
    return allCode(files);
  }

  it('clicks once when the next page is slow', async () => {
    slowHits = 0;
    const s = await record(async (session, page) => {
      await page.getByRole('link', { name: 'Pay now' }).click();
      await session.idle();
    });
    assert.equal(slowHits, 1);
    assert.deepEqual(kinds(s), ['click']);
    assert.equal(s.steps[1].clickStyle, 'locator');
    assert.ok(s.steps[1].suggestions.some((x) => x.accepted && x.assertion.type === 'urlMatches'));
  });

  it('fills each row of a table in the generated test', async () => {
    const s = await record(async (_session, page) => {
      await page.getByLabel('Qty').nth(0).click();
      await page.keyboard.type('2');
      await page.getByLabel('Qty').nth(1).click();
      await page.keyboard.type('5');
    });
    addTextCheck(s, '#sum', '2 and 5');
    const code = await runs('rows', s);
    assert.match(code, /'Apple'.*'Mango'/);
  });

  it('records Ctrl+click and Shift+click with their modifiers', async () => {
    let seen: string | null = '';
    const s = await record(async (session, page) => {
      await page.getByRole('button', { name: 'Pick row' }).click({ modifiers: ['ControlOrMeta', 'Shift'] });
      await session.idle();
      seen = await page.locator('#picked').textContent();
    });
    assert.match(seen!, /shift true/);
    assert.deepEqual(s.steps[1].modifiers, ['ControlOrMeta', 'Shift']);
    const code = await runs('modifiers', s);
    assert.match(code, /\.click\(\{ modifiers: \['ControlOrMeta', 'Shift'\] \}\)/);
  });

  it('keeps characters typed with AltGr and records quick arrow keys in a suggestion list', async () => {
    const s = await record(async (session, page) => {
      await page.getByLabel('Email').click();
      await page.keyboard.type('joe');
      const cdp = await page.context().newCDPSession(page);
      // Ctrl+Alt is AltGr on Windows. Linux types nothing for that pair, so the character is sent on its own;
      // the browser still drops it when the recorder cancels the key.
      await cdp.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: '@', code: 'KeyQ', windowsVirtualKeyCode: 81, modifiers: 3 });
      await cdp.send('Input.dispatchKeyEvent', { type: 'char', text: '@' });
      await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key: '@', code: 'KeyQ', modifiers: 3 });
      await page.keyboard.type('x.test');
      await page.keyboard.press('ArrowLeft'); // moving the caret is not a step
      await page.getByLabel('City').click();
      await page.keyboard.type('i');
      await page.getByRole('option', { name: 'Mumbai' }).waitFor();
      await page.keyboard.press('ArrowDown');
      await page.keyboard.press('ArrowDown');
      await page.keyboard.press('Enter');
      await session.idle();
      assert.equal(await page.locator('#chosen').textContent(), 'Going to Mumbai');
    });
    assert.deepEqual(kinds(s), ['fill:joe@x.test', 'fill:i', 'press:ArrowDown', 'press:ArrowDown', 'press:Enter']);
    addTextCheck(s, '#chosen', 'Going to Mumbai');
    await runs('keys', s);
  });

  it('checks a late redirect instead of replaying it as a goto', async () => {
    const s = await record(async (session, page) => {
      await page.getByRole('button', { name: 'Pay later' }).click();
      await page.waitForURL('**/done');
      await session.idle();
    });
    assert.deepEqual(kinds(s), ['click']);
    const check = s.steps[1].suggestions.find((x) => x.reason === 'navigated')!;
    assert.equal(check.accepted, true);
    const code = await runs('redirect', s);
    assert.match(code, /toHaveURL\(\/\\\/done\/, \{ timeout: \d+ \}\)/);
  });

  it('still records navigation from the address bar', async () => {
    const s = await record(async (session, page) => {
      await new Promise((r) => setTimeout(r, 1600));
      await page.goto(url + '/done'); // a browser-level navigation, like the address bar
      await session.idle();
    });
    assert.deepEqual(s.steps.map((x) => x.kind), ['goto', 'goto']);
  });

  it('masks shown passwords and card data, and never sends secrets to the panel', async () => {
    const secrets = ['hunter22', 'sesame77', '987', '4000123412341234'];
    const s = await RecorderSession.launch({ url: url + '/', viewport: VIEWPORT, headless: true, testIdAttr: 'data-testid' });
    const panel = await startPanel(s, { cwd: '.tmp', outDir: '.tmp/accuracy', port: 0, overwrite: false, gen: gen() });
    try {
      await s.start();
      const page = s.pages[0];
      await page.getByLabel('Password', { exact: true }).click();
      await page.keyboard.type('hunter');
      await page.getByRole('button', { name: 'Show' }).click();
      await s.idle();
      await page.getByLabel('Password', { exact: true }).click();
      await page.keyboard.press('End');
      await page.keyboard.type('22');
      for (const [label, value] of [['Login password', 'sesame77'], ['CVV', '987'], ['Card number', '4000123412341234'], ['Pin code', '560001']]) {
        await page.getByLabel(label).click();
        await page.keyboard.type(value);
      }
      await s.flushPending();
      const fills = s.steps.filter((x) => x.kind === 'fill');
      assert.deepEqual(fills.map((x) => [x.value, !!x.secret]), [['hunter', true], ['hunter22', true], ['sesame77', true], ['987', true], ['4000123412341234', true], ['560001', false]]);
      // times and the port of the local website are numbers that can hold "987" by chance
      const state = (await (await fetch(panel.url + 'api/state')).text()).replace(/"createdAt":\d+/g, '').replaceAll(url, '');
      for (const secret of secrets) assert.ok(!state.includes(secret), `panel state contains ${secret}`);
      assert.ok(state.includes('560001'));
    } finally {
      await panel.close();
      await s.close();
    }
  });
});
