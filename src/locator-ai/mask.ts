// Hides personal and secret data before anything is sent to an AI provider.
import type { OutlineNode, Strategy, SuggestContext } from './types';

export const MAX_CONTEXT_CHARS = 6000;
const MAX_TEXT = 80;
const MAX_ATTRIBUTE = 120;

const RULES: Array<[RegExp, string]> = [
  // addresses: keep the path, drop the login, the query and the fragment
  [/\b([a-z][a-z0-9+.-]*:\/\/)[^\s/@"']+@/gi, '$1'],
  [/((?:\b[a-z][a-z0-9+.-]*:\/\/|\/)[^\s"'<>?#]*)[?#][^\s"'<>]+/gi, '$1'],
  [/[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g, '[email]'],
  [/\b(Bearer|Basic)\s+[\w.~+/=-]+/gi, '$1 [token]'],
  [/\b(pass(?:word|code|wd)?|pwd|otp|pin|token|secret|api[_-]?key|session(?:id)?|authorization)(\s*(?:[:=]|is)\s*)[^\s,;]+/gi, '$1$2[hidden]'],
  [/\beyJ[\w-]+\.[\w-]+(?:\.[\w-]*)?/g, '[token]'],
  [/\b(?:sk|pk|rk|gsk|gh[opsu]|xox[abprs]|glpat)[-_][\w-]{8,}/gi, '[token]'],
  [/\b(?:AKIA|AIza)[\w-]{12,}/g, '[token]'],
  [/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi, '[token]'],
  [/(?<![\w+/=])(?=[\w+/=]*\d)(?=[\w+/=]*[A-Za-z])[A-Za-z0-9_+/=]{20,}/g, '[token]'],
  [/(?<![\w.])\+?\(?\d(?:[ ().-]*\d){8,}(?!\w)/g, '[phone]'],
  [/(?<!\d)\d(?:[ -]?\d){3,}(?!\d)/g, '[number]'], // one-time codes, order and account numbers
];

/** `secrets` are values that must never leave, such as everything typed while recording. */
export function maskText(text: string, secrets: readonly string[] = []): string {
  let out = text;
  for (const s of [...new Set(secrets)].filter((x) => x.trim().length >= 3).sort((a, b) => b.length - a.length)) out = out.split(s).join('[input]');
  for (const [pattern, replacement] of RULES) out = out.replace(pattern, replacement);
  return out;
}

/** A suggestion that quotes a masked value cannot match the real page. */
export const hasMask = (text: string): boolean => /\[(?:email|token|phone|number|hidden|input)\]/.test(text);

const clip = (s: string, n: number) => (s.length > n ? s.slice(0, n) + '…' : s);

function maskNode(node: OutlineNode, secrets: readonly string[]): OutlineNode {
  const attributes: Record<string, string> = {};
  // `value` is what a field contains: never sent, even when a caller includes it by mistake
  for (const [key, value] of Object.entries(node.attributes)) if (key.toLowerCase() !== 'value' && value) attributes[key] = clip(maskText(value, secrets), MAX_ATTRIBUTE);
  return {
    tag: node.tag,
    attributes,
    ...(node.text ? { text: clip(maskText(node.text, secrets), MAX_TEXT) } : {}),
    ...(node.children?.length ? { children: node.children.map((c) => maskNode(c, secrets)) } : {}),
  };
}

export interface RawContext extends Omit<SuggestContext, 'strategies'> {
  strategies: readonly Strategy[];
}

/** Mask everything, then drop the least useful parts until it fits. */
export function buildContext(raw: RawContext, secrets: readonly string[] = [], limit = MAX_CONTEXT_CHARS): SuggestContext {
  const context: SuggestContext = {
    platform: raw.platform,
    strategies: raw.strategies,
    page: clip(maskText(raw.page.replace(/[?#].*$/s, ''), secrets), 200),
    currentLocator: clip(maskText(raw.currentLocator, secrets), 300),
    element: maskNode(raw.element, secrets),
    parent: raw.parent ? maskNode(raw.parent, secrets) : null,
    siblings: raw.siblings.map((s) => maskNode(s, secrets)),
  };
  const size = () => JSON.stringify(context).length;
  while (size() > limit && context.siblings.length) context.siblings.pop();
  if (size() > limit) delete context.element.children;
  if (size() > limit) context.parent = null;
  if (size() > limit) context.element.attributes = Object.fromEntries(Object.entries(context.element.attributes).slice(0, 10));
  return context;
}
