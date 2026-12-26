// Runs the whole feature: the rules first, then the AI providers in order, then a clear warning.
import { hasMask } from './mask';
import { parseSuggestions } from './schema';
import { ProviderError, type LocatorProvider, type SuggestContext, type Suggestion } from './types';

export const TIMEOUT_MS = 60_000;
export const MAX_RESULTS = 3;

/** A locator that was tested on the live page or screen: it matches exactly one element, the recorded one. */
export interface VerifiedLocator {
  code: string;
  score: number;
  reason: string;
  source: string; // "rules" or the provider's name
}

export type Verdict<T> = { ok: true; locator: T } | { ok: false; why: string };

export interface SuggestOptions<T extends VerifiedLocator> {
  /** Verified locators from the rules, in any order. */
  rules: T[];
  /** Is this one steady enough to use without asking an AI? */
  isGood(locator: T): boolean;
  /** null = AI is off. */
  providers: LocatorProvider[] | null;
  context(): Promise<SuggestContext> | SuggestContext;
  verify(suggestion: Suggestion): Promise<Verdict<T>>;
  signal?: AbortSignal;
  timeoutMs?: number;
}

export interface SuggestResult<T> {
  locators: T[]; // best first, at most 3
  source: string; // who found the first one: "rules" or a provider
  warning: string | null;
  notes: string[]; // what happened with each provider, for the user
  cancelled: boolean;
}

function rank<T extends VerifiedLocator>(list: T[]): T[] {
  const seen = new Set<string>();
  return [...list]
    .sort((a, b) => b.score - a.score || a.code.length - b.code.length)
    .filter((l) => !seen.has(l.code) && seen.add(l.code))
    .slice(0, MAX_RESULTS);
}

/** Run a job with a time limit. It ends on time even when the job ignores the signal. */
async function limited<R>(job: (signal: AbortSignal) => Promise<R>, timeoutMs: number, outer?: AbortSignal): Promise<R> {
  const inner = new AbortController();
  let timer: NodeJS.Timeout | undefined;
  let stop = () => {};
  const ended = new Promise<never>((_, reject) => {
    const end = (error: ProviderError) => {
      reject(error);
      inner.abort(error);
    };
    timer = setTimeout(() => end(new ProviderError('timeout', `did not answer within ${Math.round(timeoutMs / 1000)} seconds`)), timeoutMs);
    stop = () => end(new ProviderError('cancelled', 'was cancelled'));
    if (outer?.aborted) stop();
    else outer?.addEventListener('abort', stop, { once: true });
  });
  try {
    return await Promise.race([job(inner.signal), ended]);
  } finally {
    clearTimeout(timer);
    outer?.removeEventListener('abort', stop);
  }
}

export async function suggestLocators<T extends VerifiedLocator>(o: SuggestOptions<T>): Promise<SuggestResult<T>> {
  const rules = rank(o.rules);
  const notes: string[] = [];
  const done = (locators: T[], warning: string | null, cancelled = false): SuggestResult<T> => ({ locators, source: locators[0]?.source ?? 'rules', warning, notes, cancelled });
  const good = rules.filter((l) => o.isGood(l));
  if (good.length) return done(rank(rules), null);

  const keep = rules.length ? 'The best locator from the rules was kept. It may break when the page changes.' : 'No locator matches only this element.';
  const ask = 'Ask the developers to add a test ID to it.';
  if (!o.providers) return done(rules, `${keep} AI help is off. ${ask}`);

  const context = await o.context();
  for (const provider of o.providers) {
    try {
      const { ok, reason } = await limited((signal) => provider.isAvailable(signal), 15_000, o.signal);
      if (!ok) {
        notes.push(`${provider.name}: skipped, ${reason ?? 'not available'}.`);
        continue;
      }
      const suggestions = parseSuggestions(await limited((signal) => provider.suggest(context, signal), o.timeoutMs ?? TIMEOUT_MS, o.signal), context.strategies);
      const accepted: T[] = [];
      for (const s of suggestions) {
        if (o.signal?.aborted) throw new ProviderError('cancelled', 'was cancelled');
        const verdict: Verdict<T> = hasMask(s.value + (s.name ?? '')) ? { ok: false, why: 'uses a hidden value' } : await o.verify(s);
        if (verdict.ok) accepted.push(verdict.locator);
        else notes.push(`${provider.name}: refused ${s.strategy} "${[s.value, s.name].filter(Boolean).join(' / ')}", it ${verdict.why}.`);
      }
      if (accepted.length) {
        const locators = rank([...accepted, ...rules]);
        return done(locators, locators.some((l) => o.isGood(l)) ? null : `These locators work now, but they may break when the page changes. ${ask}`);
      }
      if (!suggestions.length) notes.push(`${provider.name}: found nothing.`);
    } catch (error) {
      if (error instanceof ProviderError && error.code === 'cancelled') return done(rules, 'Cancelled. The locator was not changed.', true);
      notes.push(`${provider.name}: ${error instanceof ProviderError ? error.message : 'failed'}.`);
    }
  }
  return done(rules, `No AI provider found a better locator. ${keep} ${ask}`);
}
