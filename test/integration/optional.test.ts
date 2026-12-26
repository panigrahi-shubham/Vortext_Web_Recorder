// "Skip if not shown": a cookie popup that comes on some visits only.
import assert from 'node:assert/strict';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { after, before, describe, it } from 'node:test';
import { generate } from '../../src/codegen';
import { RecorderSession } from '../../src/recorder/session';
import type { GenerateOptions, Step } from '../../src/types';
import { makeProject, runPlaywright, typecheck } from './helpers';

const VIEWPORT = { width: 1280, height: 800 };
const page = (popup: boolean) => `<!doctype html><title>Shop</title><h1>Shop</h1>
<button id="buy" onclick="document.getElementById('msg').textContent='Added'">Add to cart</button><p id="msg" role="status"></p>
<script>if(${popup})setTimeout(()=>{const d=document.createElement('div');d.setAttribute('role','dialog');d.setAttribute('aria-label','Cookies');
d.style='position:fixed;inset:0;background:#fff';d.innerHTML='<p>We use cookies</p><button>Accept all</button>';
d.querySelector('button').onclick=()=>{d.remove();fetch('/accepted')};document.body.append(d)},400)</script>`;

describe('skip if not shown', { timeout: 180000 }, () => {
  let server: http.Server;
  let url = '';
  let popup = true;
  let accepted = 0;
  let steps: Step[] = [];
  const opts = (style: 'pom' | 'flat'): GenerateOptions => ({ style, flowName: 'buy with cookies', baseURL: url, viewport: VIEWPORT } as GenerateOptions);

  before(async () => {
    server = http.createServer((req, res) => {
      if (req.url === '/accepted') accepted++;
      res.setHeader('content-type', 'text/html');
      res.end(req.url === '/' ? page(popup) : '');
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const s = await RecorderSession.launch({ url: url + '/', viewport: VIEWPORT, headless: true, testIdAttr: 'data-testid', ui: false });
    try {
      await s.start();
      await s.pages[0].getByRole('button', { name: 'Accept all' }).click();
      await s.idle();
      await s.pages[0].getByRole('button', { name: 'Add to cart' }).click();
      await s.idle();
      assert.deepEqual(s.steps.map((x) => x.kind), ['goto', 'click', 'click']);
      assert.throws(() => s.updateStep(s.steps[0].id, { optional: true }), /needs a click/);
      s.updateStep(s.steps[1].id, { optional: true });
      steps = structuredClone(s.steps);

      // reopened: the replay goes on without the popup too
      popup = false;
      await s.load(steps);
      const state = await s.replayLoaded();
      assert.deepEqual([state.status, state.message, state.done], ['done', null, 3]);
      popup = true;
    } finally {
      await s.close();
    }
  });
  after(() => server.close());

  for (const style of ['pom', 'flat'] as const) {
    it(`passes with and without the popup (${style})`, async () => {
      const { files } = generate(steps, opts(style));
      const { dir, outDir } = makeProject(`optional-${style}`, files);
      const types = await typecheck(outDir);
      assert.equal(types.code, 0, types.output);
      for (popup of [true, false]) {
        accepted = 0;
        const run = await runPlaywright(dir, { TPHUB_BASE_URL: url });
        assert.equal(run.code, 0, run.output);
        assert.equal(accepted, popup ? 1 : 0, 'the popup is closed exactly when it is there');
      }
    });
  }

  it('a normal step still fails when its element is missing', async () => {
    popup = false;
    const { files } = generate(steps.map((s) => ({ ...s, optional: undefined })), opts('flat'));
    assert.ok(!files.some((f) => f.path === 'utils/optional.ts'));
    const { dir } = makeProject('optional-off', files);
    assert.equal((await runPlaywright(dir, { TPHUB_BASE_URL: url })).code, 1);
  });
});
