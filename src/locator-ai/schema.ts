// Checks a provider's answer. Everything a provider returns is untrusted.
import { ProviderError, type Strategy, type Suggestion } from './types';

const MAX_LOCATORS = 10;
const LIMITS = { value: 300, name: 200, reason: 400 };

const bad = (what: string) => new ProviderError('bad_output', `gave an answer Vortex cannot use (${what})`);

/** Accepts exactly {"locators":[{strategy,value,name?,reason}]}. Anything else is refused as a whole. */
export function parseSuggestions(raw: string, allowed: readonly Strategy[]): Suggestion[] {
  if (raw.length > 50_000) throw bad('too long');
  const text = raw.trim().replace(/^```(?:json)?\s*\n([\s\S]*?)\n?```$/, '$1');
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    throw bad('not JSON');
  }
  const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
  if (!isObject(data) || Object.keys(data).some((k) => k !== 'locators') || !Array.isArray(data.locators)) throw bad('no list of locators');
  if (data.locators.length > MAX_LOCATORS) throw bad('too many locators');
  return data.locators.map((item: unknown): Suggestion => {
    if (!isObject(item) || Object.keys(item).some((k) => !['strategy', 'value', 'name', 'reason'].includes(k))) throw bad('unknown fields');
    const { strategy, value, name, reason } = item;
    if (typeof strategy !== 'string' || !(allowed as readonly string[]).includes(strategy)) throw bad('a strategy that is not allowed');
    if (typeof value !== 'string' || !value.trim() || value.length > LIMITS.value) throw bad('a missing or too long value');
    if (name !== undefined && name !== null && (typeof name !== 'string' || name.length > LIMITS.name)) throw bad('a wrong name');
    if (typeof reason !== 'string' || reason.length > LIMITS.reason) throw bad('a missing or too long reason');
    return { strategy: strategy as Strategy, value: value.trim(), ...(typeof name === 'string' && name.trim() ? { name: name.trim() } : {}), reason: reason.replace(/\s+/g, ' ').trim() };
  });
}

/** Why a CSS selector is refused before it is even tried, or null when it may be tried. */
export function cssProblem(selector: string, looksGenerated: (name: string) => boolean): string | null {
  const bare = selector.replace(/"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'/g, '""'); // look at the structure, not at quoted values
  if (/>>|^\s*[\w-]+\s*=|\/\/|[,{};<\\]/.test(bare)) return 'is not a plain CSS selector';
  const pseudo = [...bare.matchAll(/::?([\w-]+)/g)].map((m) => m[1].toLowerCase());
  const position = pseudo.filter((p) => /^(?:nth-|first-|last-|only-)/.test(p));
  if (pseudo.some((p) => !/^(?:nth-child|nth-of-type|first-child|last-child|first-of-type|last-of-type|not|has|is)$/.test(p))) return 'uses a selector Vortex does not allow';
  if (position.length > 1) return 'is a chain of positions, which breaks when the page changes';
  if (bare.trim().split(/\s*[>+~]\s*|\s+/).length > 4) return 'is too long a chain';
  for (const m of bare.matchAll(/([.#])((?:[\w-]|[^\x00-\x7f])+)/g)) if (looksGenerated(m[2])) return `uses "${m[2]}", which looks generated`;
  for (const m of selector.matchAll(/\[\s*(?:id|class)\s*[~|^$*]?=\s*["']?([^"'\]]+)/gi)) if (m[1].split(/\s+/).some(looksGenerated)) return `uses "${m[1]}", which looks generated`;
  return null;
}
