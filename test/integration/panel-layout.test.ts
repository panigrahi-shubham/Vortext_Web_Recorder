// The side panel page itself, on a fake session: what is visible when, and that updates never disturb the user.
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, beforeEach, describe, it } from 'node:test';
import { chromium, type Browser, type Page } from 'playwright';
import type { RecorderSession } from '../../src/recorder/session';
import { startPanel, type Panel } from '../../src/server/panel';
import type { Step } from '../../src/types';
import { ROOT } from './helpers';

const page = { url: 'https://example.test/', title: '', heading: null, tab: 0 };
const common = { page, target: null, preAssert: false, clickStyle: 'locator' as const, suggestions: [], warnings: [], createdAt: 0 };
const button = (id: string, name: string, score: number): Step => ({
  ...common, id, kind: 'click', target: { kind: 'role', chain: { frames: [], parts: [{ kind: 'role', role: 'button', name }] }, score, code: `page.getByRole('button', { name: '${name}' })`, warnings: [], role: 'button', name, tag: 'button', text: name, inputType: null, label: null, placeholder: null, testId: null, nameAttr: null, anchor: null, describe: `button "${name}"` },
  suggestions: [{ id: id + '-a', assertion: { type: 'urlMatches', target: null, expected: 'x', regex: true }, label: 'URL changed', reason: 'navigated', score: 90, accepted: false, pageUrl: page.url }],
});

describe('side panel layout', { timeout: 90000 }, () => {
  let browser: Browser;
  let panel: Panel;
  let ui: Page;
  let errors: string[];
  let session: any;
  before(async () => {
    fs.mkdirSync(path.join(ROOT, '.tmp'), { recursive: true });
    const root = fs.mkdtempSync(path.join(ROOT, '.tmp', 'panel-layout-'));
    fs.mkdirSync(path.join(root, 'tests', 'shop'), { recursive: true });
    session = Object.assign(new EventEmitter(), { pages: [], mode: 'record', busy: false, lastError: null, lastSettle: null, replayState: null, currentPage: () => null, flushPending: async () => {}, defaultClickStyle: 'locator',
      updateStep(id: string, patch: { comment?: string; suggestion?: { accepted: boolean } }) {
        const s = session.steps.find((x: Step) => x.id === id);
        if (patch.comment !== undefined) s.comment = patch.comment;
        if (patch.suggestion) s.suggestions[0].accepted = patch.suggestion.accepted;
        session.emit('update');
        return s;
      } });
    panel = await startPanel(session as RecorderSession, { frameworkRoot: root, module: 'shop', cwd: root, outDir: path.join(root, 'tests'), port: 0, overwrite: false, gen: { flowName: 'Layout', viewport: { width: 1280, height: 720 }, style: 'pom', keepSecrets: false } });
    browser = await chromium.launch({ headless: true });
  });
  after(async () => {
    await browser?.close();
    await panel?.close();
  });
  beforeEach(async () => {
    session.steps = [{ ...common, id: 's1', kind: 'goto', value: page.url }, button('s2', 'Strong', 90), button('s3', 'Weak', 30), button('s4', 'Last', 90)];
    session.replayState = null;
    await ui?.close();
    ui = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    errors = [];
    ui.on('pageerror', (e) => errors.push(e.message));
    await ui.goto(panel.url);
    await ui.locator('.card').nth(3).waitFor();
  });
  const push = async (step: Step) => {
    session.steps = [...session.steps, step];
    session.emit('update');
    await ui.locator(`.card[data-id="${step.id}"]`).waitFor();
  };
  const open = () => ui.locator('.card.open').evaluateAll((cards) => cards.map((c) => (c as HTMLElement).dataset.id));

  it('opens only the newest step, and leaves steps the user opened alone', async () => {
    assert.deepEqual(await open(), ['s4']);
    await ui.locator('.card').nth(1).locator('.title').click();
    assert.equal(await ui.locator('.card').nth(1).locator('.title').getAttribute('aria-expanded'), 'true');
    await push(button('s5', 'Newer', 90));
    assert.deepEqual(await open(), ['s2', 's5']);
    assert.deepEqual(errors, []);
  });

  it('keeps text, focus and the typed edit when an update arrives while typing', async () => {
    const note = ui.locator('.card[data-id="s4"] input.note');
    await note.click();
    await note.pressSequentially('half');
    await push(button('s5', 'Newer', 90));
    await note.pressSequentially(' done');
    assert.equal(await note.inputValue(), 'half done');
    assert.deepEqual(await ui.locator('.card').evaluateAll((c) => c.map((x) => (x as HTMLElement).dataset.id)), ['s1', 's2', 's3', 's4', 's5']);
    await note.press('Tab');
    for (let i = 0; i < 50 && !session.steps[3].comment; i++) await new Promise((r) => setTimeout(r, 50));
    assert.equal(session.steps[3].comment, 'half done');
  });

  it('refreshes the step after a checkbox is ticked and keeps the keyboard there', async () => {
    const check = ui.locator('.card[data-id="s4"] input[data-act="sug"]');
    await check.focus();
    await ui.keyboard.press('Space');
    await ui.locator('.card[data-id="s4"] .sum').filter({ hasText: '1 on' }).waitFor({ state: 'attached' });
    assert.equal(await check.isChecked(), true);
    assert.equal(await ui.evaluate(() => (document.activeElement as HTMLElement).dataset.act), 'sug');
  });

  it('swings the trace out at weak locators', async () => {
    const x = await ui.locator('#trace circle').evaluateAll((c) => c.map((e) => Number(e.getAttribute('cx'))));
    assert.equal(x.length, 5, 'four steps and the live pen');
    assert.ok(x[2] > x[1] + 20, String(x));
    assert.equal(x[1], x[3]);
  });

  it('shows replay controls only for a reopened test, and opens the step a replay stopped at', async () => {
    assert.equal(await ui.getByRole('button', { name: 'Replay steps in browser' }).isVisible(), false);
    assert.equal(await ui.getByRole('button', { name: 'I did this step by hand' }).isVisible(), false);
    session.replayState = { status: 'stopped', done: 1, total: 4, message: 'Step 2: nothing matched' };
    session.emit('update');
    await ui.getByRole('button', { name: 'Continue replay' }).waitFor();
    assert.deepEqual(await open(), ['s2', 's4']);
    await ui.locator('.card[data-id="s2"] .title').click(); // the user may close it again
    session.emit('update');
    await ui.waitForTimeout(400);
    assert.deepEqual(await open(), ['s4']);
  });

  it('fits narrow and wide windows; a narrow one shows one pane at a time', async () => {
    for (const width of [360, 600, 900, 1600]) {
      await ui.setViewportSize({ width, height: 700 });
      assert.equal(await ui.evaluate(() => document.documentElement.scrollWidth - innerWidth), 0, `sideways scrolling at ${width}`);
      await ui.getByRole('button', { name: 'Save files', exact: true }).click({ trial: true });
    }
    await ui.setViewportSize({ width: 420, height: 700 });
    assert.equal(await ui.locator('#flowName').isVisible(), false);
    await ui.getByRole('button', { name: 'Test and code' }).click();
    assert.equal(await ui.locator('#flowName').isVisible(), true);
    assert.equal(await ui.locator('#steps').isVisible(), false);
    // narrowing the window keeps the pane that was in use
    await ui.setViewportSize({ width: 1280, height: 700 });
    await ui.locator('.card').first().locator('.title').click();
    await ui.locator('#flowName').click();
    await ui.setViewportSize({ width: 420, height: 700 });
    assert.equal(await ui.locator('#flowName').isVisible(), true);
    assert.deepEqual(errors, []);
  });
});
