// "Suggest better locator" for web pages: finds the recorded element again, and tests locators on the live page.
import type { ElementHandle, Frame, JSHandle, Page } from 'playwright';
import { BASE_SCORES, dynamicInfo, looksGenerated, looksUtilityClass, scoreCandidate } from '../locators/rank';
import { frameSelectors, toTargetRef, verifyOne, chooseLocator } from '../locators/verify';
import { toLocator } from '../locators/render';
import { routePattern } from '../suggest/suggest';
import type { Candidate, CandidateKind, ElementDescriptor, LocatorPart, RankedCandidate, Step } from '../types';
import { buildContext } from './mask';
import { cssProblem } from './schema';
import { STRATEGIES, type LocatorProvider, type OutlineNode, type Suggestion } from './types';
import { suggestLocators, type SuggestResult, type Verdict, type VerifiedLocator } from './suggest';

export interface WebLocator extends VerifiedLocator {
  candidate: RankedCandidate;
}

export interface Recorded {
  frame: Frame;
  handle: ElementHandle;
}

const ROLES = new Set(
  ('alert alertdialog article banner blockquote button caption cell checkbox columnheader combobox complementary contentinfo definition deletion dialog directory document emphasis feed figure form grid gridcell group heading img insertion ' +
    'link list listbox listitem log main marquee math menu menubar menuitem menuitemcheckbox menuitemradio meter navigation note option progressbar radio radiogroup region row rowgroup rowheader scrollbar search searchbox separator slider ' +
    'spinbutton status switch tab table tablist tabpanel term textbox timer toolbar tooltip tree treegrid treeitem').split(' '),
);

type Hub = { __tphub: { describe(el: unknown, ancestors: boolean): ElementDescriptor; outline(el: unknown): { element: OutlineNode; parent: OutlineNode | null; siblings: OutlineNode[] } } };

const describeLive = (handle: ElementHandle): Promise<ElementDescriptor> => handle.evaluate((el) => (window as unknown as Hub).__tphub.describe(el, true));

/**
 * The element a step was recorded on, on the page as it is now. The element itself is used while it is still
 * there. After a reload or a visit to another page it is looked up again, and must still look the same.
 */
export async function findRecorded(page: Page | undefined, step: Step, known: JSHandle | undefined): Promise<Recorded> {
  const target = step.target!;
  const element = known?.asElement();
  if (element && (await element.evaluate((n) => n.isConnected).catch(() => false))) {
    const frame = await element.ownerFrame();
    if (frame) return { frame, handle: element };
  }
  if (!page || page.isClosed()) throw new Error('The browser tab of this step is closed. Open it again, then try again.');
  if (routePattern(page.url()) !== routePattern(step.page.url)) throw new Error(`This step was recorded on ${pathOf(step.page.url)}. Open that page in the recorder's browser, then try again.`);
  if (target.kind === 'coords') throw new Error('This step only knows a point on the page, and the page has changed since. Record the step again, then try again.');
  const locator = toLocator(page, target.chain);
  const count = await locator.count().catch(() => 0);
  if (!count) throw new Error('The element is not on the page now. Bring it back (for example, open the popup again), then try again.');
  const handle = count === 1 ? await locator.elementHandle({ timeout: 2000 }).catch(() => null) : null;
  const frame = await handle?.ownerFrame();
  const now = handle && (await describeLive(handle).catch(() => null));
  if (!handle || !frame || !now || now.tag !== target.tag || now.role !== target.role || now.name !== target.name || now.testId !== target.testId) {
    throw new Error('Vortex cannot tell for certain which element was recorded, because the page has changed. Record the step again, then try again.');
  }
  return { frame, handle };
}

const pathOf = (url: string): string => {
  try {
    return new URL(url).pathname;
  } catch {
    return 'another page';
  }
};

const WHY: Record<CandidateKind, string> = {
  testId: 'It uses a test ID, which is made for tests and rarely changes.',
  role: 'It finds the element by its role and name, the way a user sees it.',
  label: "It uses the field's label.",
  placeholder: "It uses the field's placeholder text.",
  altText: "It uses the image's description.",
  title: "It uses the element's title.",
  text: 'It uses the visible text.',
  scoped: 'It finds the row or card by its text, then the element inside it.',
  css: 'It uses the page markup, which can change.',
  nth: 'It uses the position on the page, which can change.',
  coords: 'It uses a point on the page.',
};

const last = (c: Candidate) => c.chain.parts[c.chain.parts.length - 1];

/** Steady enough to use without asking an AI. */
export function isGoodLocator(c: RankedCandidate): boolean {
  if (!c.usable || c.dynamic || (c.dynamicLevel ?? 0) > 0 || c.kind === 'nth' || c.kind === 'coords') return false;
  const part = last(c);
  if (c.kind === 'role') return part?.kind === 'role' && part.name !== undefined; // "the only button" stops being true
  if (c.kind === 'css') return part?.kind === 'css' && /^(?:#[\w-]+|[a-z]*\[name="[^"]+"\])$/.test(part.selector);
  return true;
}

const asLocator = (candidate: RankedCandidate, source: string, reason: string): WebLocator => ({ code: candidate.code, score: candidate.score, source, reason, candidate });

/** A suggestion as a locator, made from the allowed kinds only. A string = why it is refused. */
export function toPart(s: Suggestion): LocatorPart | string {
  if (s.strategy === 'role') {
    const role = s.value.toLowerCase();
    return ROLES.has(role) ? { kind: 'role', role, ...(s.name ? { name: s.name } : {}) } : 'is not a known role';
  }
  if (s.strategy === 'css') return cssProblem(s.value, (n) => looksGenerated(n) || looksUtilityClass(n)) ?? { kind: 'css', selector: s.value };
  if (s.strategy === 'testId') return { kind: 'testId', value: s.value };
  return { kind: s.strategy, value: s.value };
}

/** Accept a suggestion only when it matches exactly one element on the live page, and that is the recorded one. */
export async function verifySuggestion(at: Recorded, s: Suggestion, source: string): Promise<Verdict<WebLocator>> {
  const part = toPart(s);
  if (typeof part === 'string') return { ok: false, why: part };
  const frames = await frameSelectors(at.frame);
  const dynamic = dynamicInfo(s.strategy === 'role' ? s.name : s.strategy === 'css' ? '' : s.value);
  const kind: CandidateKind = s.strategy;
  const candidate = (p: LocatorPart): Candidate => ({
    kind,
    chain: { frames, parts: [p] },
    base: s.strategy === 'role' && !s.name ? 65 : BASE_SCORES[kind],
    dynamic: dynamic.level > 0,
    dynamicLevel: dynamic.level,
    warnings: dynamic.level ? [`"${s.name ?? s.value}" looks dynamic (${dynamic.reasons.join(', ')})`] : [],
  });
  const tries = [part];
  if (part.kind !== 'css' && part.kind !== 'testId' && !(part.kind === 'role' && part.name === undefined)) tries.push({ ...part, exact: true } as LocatorPart); // names match parts of words unless exact
  let count = 0;
  for (const p of tries) {
    const { cand, v } = await verifyOne(at.frame, candidate(p), at.handle);
    if (v.count === 1 && v.matchesTarget) return { ok: true, locator: asLocator(scoreCandidate(cand, v), source, s.reason || WHY[kind]) };
    count = v.count;
    if (v.count === 1) return { ok: false, why: 'matches a different element' };
    if (v.count === 0) break;
  }
  return { ok: false, why: count ? `matches ${count} elements` : 'matches nothing on the page' };
}

export interface WebSuggestOptions {
  at: Recorded;
  step: Step;
  /** One browser job at a time; the AI call itself does not hold the browser. */
  exclusive<R>(job: () => Promise<R>): Promise<R>;
  providers: LocatorProvider[] | null;
  secrets: string[];
  allowCss?: boolean;
  signal?: AbortSignal;
  timeoutMs?: number;
}

export async function suggestForStep(o: WebSuggestOptions): Promise<SuggestResult<WebLocator>> {
  const rules = await o.exclusive(async () => {
    const d = await describeLive(o.at.handle);
    const choice = await chooseLocator(o.at.frame, d, { allowCss: o.allowCss, handles: new Map([[0, o.at.handle]]) });
    return [choice.best, ...choice.alternatives].filter((c) => c.usable && c.kind !== 'coords');
  });
  let source = '';
  const named = o.providers?.map((p): LocatorProvider => ({
    name: p.name,
    isAvailable: (signal) => p.isAvailable(signal),
    suggest: (context, signal) => ((source = p.name), p.suggest(context, signal)),
  }));
  return suggestLocators<WebLocator>({
    rules: rules.map((c) => asLocator(c, 'rules', WHY[c.kind])),
    isGood: (l) => isGoodLocator(l.candidate),
    providers: named ?? null,
    context: async () => {
      const around = await o.exclusive(() => o.at.handle.evaluate((el) => (window as unknown as Hub).__tphub.outline(el)));
      return buildContext({ platform: 'web page', strategies: STRATEGIES, page: o.at.frame.url(), currentLocator: o.step.target!.kind === 'coords' ? '(none)' : o.step.target!.code, ...around }, o.secrets);
    },
    verify: (s) => o.exclusive(() => verifySuggestion(o.at, s, source)),
    signal: o.signal,
    timeoutMs: o.timeoutMs,
  });
}

/** The target of a step after one of these locators was chosen for it. */
export async function targetFor(at: Recorded, candidate: RankedCandidate) {
  return toTargetRef({ best: candidate, alternatives: [] }, await describeLive(at.handle));
}
