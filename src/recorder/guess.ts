// Turns guesses about the next step into steps that work on the page as it is now, and performs
// the one the user chooses. Looking never changes the page; nothing happens without a choice.
import { createHash } from 'node:crypto';
import type { Page } from 'playwright';
import { envVarName, paramName, propName } from '../codegen/naming';
import { toLocator } from '../locators/render';
import { chooseLocator, toTargetRef } from '../locators/verify';
import { guessNext, type Model, type RawGuess } from '../suggest/next-step';
import type { Assertion, LocatorChain, Step, TargetRef } from '../types';
import type { RecorderSession } from './session';
import { takeSnapshot, type SnapshotResult } from './snapshot';

export interface Guess {
  id: string; // stays the same while the guess does
  /** The parts of a step the panel needs to describe it. */
  step: Pick<Step, 'kind' | 'target' | 'value' | 'values' | 'assertion' | 'secret' | 'inputMode' | 'typingDelay' | 'modifiers'>;
  does: 'act' | 'ask' | 'check'; // acts in the browser, needs a text first, or only adds a check
  env?: string; // a secret that can be read from this environment variable
  tick?: { stepId: string; suggestionId: string };
  reason: string;
  risky: boolean;
}

const SHOWN = 3;
const EVERY_MS = 1500; // how often to look whether the page changed by itself

const tidy = (s: string | null | undefined) => (s ?? '').replace(/\s+/g, ' ').trim();

/** Is this check true on the page right now? */
async function holds(page: Page, a: Assertion): Promise<boolean> {
  const fits = (actual: string, whole = true) => (a.regex ? new RegExp(String(a.expected)).test(actual) : whole ? tidy(actual) === tidy(String(a.expected)) : tidy(actual).includes(tidy(String(a.expected))));
  if (a.type === 'urlMatches') return fits(page.url());
  if (a.type === 'titleMatches') return fits(await page.title());
  if (!a.target || a.target.kind === 'coords') return false;
  const loc = toLocator(page, a.target.chain);
  const count = await loc.count();
  if (a.type === 'countEquals') return count === Number(a.expected);
  if (a.type === 'hidden') return count === 0 || (count === 1 && !(await loc.isVisible()));
  if (count !== 1 || !(await loc.isVisible())) return false;
  const quick = { timeout: 1000 };
  switch (a.type) {
    case 'visible': return true;
    case 'enabled': return loc.isEnabled(quick);
    case 'disabled': return loc.isDisabled(quick);
    case 'editable': return loc.isEditable(quick);
    case 'checked': return loc.isChecked(quick);
    case 'unchecked': return !(await loc.isChecked(quick));
    case 'textEquals': return fits((await loc.textContent(quick)) ?? '');
    case 'textContains': return fits((await loc.textContent(quick)) ?? '', false);
    case 'valueEquals': return fits(await loc.inputValue(quick));
    case 'attributeEquals': return fits((await loc.getAttribute(a.attrName ?? '', quick)) ?? '');
    default: return false;
  }
}

/** The element of a guess with a locator that finds exactly it, or null. */
async function locate(res: SnapshotResult, raw: RawGuess, allowCss: boolean): Promise<TargetRef | null> {
  if (raw.el) {
    const choice = await chooseLocator(res.frameOf.get(raw.el)!, raw.el.d, { allowCss });
    return choice.best.usable && choice.best.kind !== 'coords' ? toTargetRef(choice, raw.el.d) : null;
  }
  const saved = raw.saved?.target;
  if (!saved || saved.kind === 'coords') return null;
  const loc = toLocator(res.page, saved.chain);
  return (await loc.count()) === 1 && (await loc.isVisible()) && (raw.kind === 'hover' || (await loc.isEnabled({ timeout: 1000 }))) ? saved : null;
}

async function resolve(res: SnapshotResult, raw: RawGuess, allowCss: boolean): Promise<Guess | null> {
  const { kind, saved } = raw;
  const make = (step: Omit<Guess['step'], 'kind'>, does: Guess['does'], extra: Partial<Guess> = {}): Guess => ({
    id: 'guess-' + createHash('sha1').update([raw.key, step.target?.code, step.value, step.assertion?.type].join('|')).digest('hex').slice(0, 10),
    step: { kind, ...step }, does, reason: raw.reason, risky: raw.risky, ...extra,
  });
  if (kind === 'assert') {
    if (!raw.assertion || !(await holds(res.page, raw.assertion))) return null;
    return make({ target: raw.assertion.target, assertion: raw.assertion }, 'check', { tick: raw.tick });
  }
  if (kind === 'goto') {
    // the same page of the site being recorded, which may be another copy of it (staging, localhost)
    const to = new URL(raw.value ?? saved!.page.url);
    return make({ target: null, value: new URL(to.pathname + to.search + to.hash, res.page.url()).href }, 'act');
  }
  if (kind === 'press' && !raw.el && !saved?.target) return make({ target: null, value: raw.value }, 'act');
  if (kind === 'waitHidden' && !raw.el) {
    const gone = saved?.target && (await holds(res.page, { type: 'hidden', target: saved.target }));
    return gone ? make({ target: saved!.target }, 'check') : null;
  }
  const target = await locate(res, raw, allowCss);
  if (!target) return null;
  if (kind === 'waitVisible' || kind === 'waitHidden') return make({ target }, 'check');
  if (kind === 'fill') {
    const name = raw.secret ? envVarName(paramName(propName(target))) : '';
    const env = raw.secret && process.env[name] ? name : undefined;
    return make({ target, value: raw.value, secret: raw.secret, inputMode: saved?.inputMode, typingDelay: saved?.typingDelay }, 'ask', { env });
  }
  if (kind === 'select') {
    const options = await toLocator(res.page, target.chain).evaluate((el) => Array.from((el as HTMLSelectElement).options ?? [], (o) => o.value));
    if (!raw.values?.length || !raw.values.every((v) => options.includes(v))) return null;
  }
  return make({ target, value: raw.value, values: raw.values, modifiers: saved?.modifiers }, 'act');
}

/** Verified guesses for the page as it is now. */
export async function findGuesses(page: Page, steps: Step[], model: Model, opts: { tab: number; allowCss: boolean }): Promise<Guess[]> {
  const res = await takeSnapshot(page);
  const out: Guess[] = [];
  for (const raw of guessNext({ steps, snap: res.snap, tab: opts.tab, model })) {
    const guess = await resolve(res, raw, opts.allowCss).catch(() => null);
    const same = (g: Guess) => g.step.kind === guess!.step.kind && !!g.step.target && g.step.target.code === guess!.step.target?.code && g.step.value === guess!.step.value && g.step.assertion?.type === guess!.step.assertion?.type;
    if (guess && !out.some(same)) out.push(guess);
    if (out.length === SHOWN) break;
  }
  return out;
}

/** Keeps the guesses up to date while recording. */
export class Guesser {
  on = true;
  guesses: Guess[] = [];
  private page: Page | null = null;
  private madeFor = -1; // number of steps the guesses follow
  private seen: string | null = null; // state of the page they were made for
  private stale = true;
  private running = false;
  private taking = false;
  private soon: NodeJS.Timeout | null = null;
  private readonly timer: NodeJS.Timeout;

  constructor(private session: RecorderSession, private model: () => Model, private changed: () => void) {
    session.on('update', this.refresh);
    this.timer = setInterval(() => void this.watch(), EVERY_MS);
    this.timer.unref();
  }

  close(): void {
    clearInterval(this.timer);
    if (this.soon) clearTimeout(this.soon);
    this.session.off('update', this.refresh);
    this.on = false;
  }

  setOn(on: boolean): void {
    this.on = on;
    this.refresh();
  }

  refresh = (): void => {
    this.stale = true;
    this.soon ??= setTimeout(() => {
      this.soon = null;
      void this.look();
    }, 100);
  };

  private active(): Page | null {
    const { session } = this;
    const replaying = session.replayState && session.replayState.status !== 'done';
    return this.on && session.mode !== 'pause' && !replaying && session.steps.length ? session.currentPage() : null;
  }

  /** Changes whenever the page does. */
  private async stateOf(page: Page): Promise<string> {
    return page.url() + ' ' + (await page.mainFrame().evaluate('window.__tphub ? window.__tphub.mutationCount : 0'));
  }

  private async watch(): Promise<void> {
    if (this.running || this.taking || this.session.busy) return;
    const page = this.active();
    if (!page) return;
    if (!this.stale && (await this.stateOf(page).catch(() => this.seen)) === this.seen) return;
    await this.look();
  }

  private async look(): Promise<void> {
    if (this.running || this.taking) return; // looks again afterwards, because `stale` is still set
    this.running = true;
    try {
      const page = this.active();
      if (!page) return this.show([], null);
      if (this.session.busy) return; // the running action reports when it is done
      this.stale = false;
      const count = this.session.steps.length;
      const seen = await this.stateOf(page);
      const guesses = await findGuesses(page, this.session.steps, this.model(), { tab: this.session.pages.indexOf(page), allowCss: !!this.session.opts.allowCss });
      if (this.stale || this.session.busy || count !== this.session.steps.length || page !== this.active()) return void (this.stale = true);
      this.madeFor = count;
      this.seen = seen;
      this.show(guesses, page);
    } catch {
      this.stale = true; // the page was navigating: watch() tries again
    } finally {
      this.running = false;
      if (this.stale && !this.session.busy && this.active()) this.refresh();
    }
  }

  private show(guesses: Guess[], page: Page | null): void {
    const before = JSON.stringify(this.guesses);
    this.guesses = guesses;
    this.page = page;
    if (JSON.stringify(guesses) !== before) this.changed();
  }

  private get(id: string): Guess {
    const guess = this.guesses.find((g) => g.id === id);
    if (!guess || !this.page || this.madeFor !== this.session.steps.length) throw new Error('This suggestion is out of date. Look at the new ones.');
    return guess;
  }

  /** Outline the element in the page; without an id the outline goes away. */
  async point(id?: string): Promise<void> {
    const page = this.page;
    if (!page || page.isClosed()) return;
    for (const f of page.frames()) await f.evaluate('window.__tphub && window.__tphub.showTarget && window.__tphub.showTarget(null)').catch(() => {});
    const chain: LocatorChain | undefined = id ? this.guesses.find((g) => g.id === id)?.step.target?.chain : undefined;
    if (!chain) return;
    await toLocator(page, chain).evaluate((el) => (window as unknown as { __tphub: { showTarget?(e: unknown): void } }).__tphub.showTarget?.(el), undefined, { timeout: 1000 }).catch(() => {});
  }

  /** Do the guessed step in the browser and record it. `text` is what to type, when the guess asks for it. */
  async take(id: string, text?: string): Promise<void> {
    if (this.taking || this.session.busy) throw new Error('Wait for the current action to finish.');
    const guess = this.get(id);
    const page = this.page!;
    const { step } = guess;
    let value = step.value;
    if (step.kind === 'fill') {
      value = text || step.value || (guess.env && process.env[guess.env]);
      if (!value) throw new Error('Enter the text to type first.');
    }
    this.taking = true;
    try {
      await this.point();
      if (guess.tick) this.session.updateStep(guess.tick.stepId, { suggestion: { id: guess.tick.suggestionId, accepted: true } });
      else if (guess.does === 'check') await this.session.addCheck(page, step.kind as 'assert', step.target, step.assertion);
      else if (step.kind === 'goto') await this.session.openUrl(page, value!);
      else {
        await this.session.perform(page, step.target?.chain ?? null, {
          type: step.kind, value, key: step.kind === 'press' ? value : undefined, values: step.values, secret: step.secret,
          inputMode: step.inputMode, typingDelay: step.typingDelay, modifiers: step.modifiers,
        });
      }
    } finally {
      this.taking = false;
      this.refresh();
    }
  }
}
