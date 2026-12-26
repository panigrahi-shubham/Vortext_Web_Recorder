// "Suggest better locator": shared types. No browser, device or network code here.

export const STRATEGIES = ['testId', 'role', 'label', 'placeholder', 'altText', 'title', 'text', 'css'] as const;
export type Strategy = (typeof STRATEGIES)[number];

/** One suggestion, after validation. It is data: the tool builds the locator itself and never runs provider text. */
export interface Suggestion {
  strategy: Strategy;
  value: string;
  name?: string;
  reason: string;
}

/** What the tool knows about one element. Never holds what the user typed. */
export interface OutlineNode {
  tag: string;
  attributes: Record<string, string>;
  text?: string;
  children?: OutlineNode[];
}

/** The only data that leaves the computer. Made by buildContext(), which masks it and limits its size. */
export interface SuggestContext {
  platform: 'web page' | 'Android screen' | 'Android WebView page';
  strategies: readonly Strategy[];
  page: string;
  currentLocator: string;
  element: OutlineNode;
  parent: OutlineNode | null;
  siblings: OutlineNode[];
}

export interface Availability {
  ok: boolean;
  reason?: string;
}

export interface LocatorProvider {
  readonly name: string;
  isAvailable(signal?: AbortSignal): Promise<Availability>;
  /** The provider's raw answer. It is untrusted: parseSuggestions() checks it. */
  suggest(context: SuggestContext, signal: AbortSignal): Promise<string>;
}

export type ProviderErrorCode = 'timeout' | 'cancelled' | 'rate_limit' | 'bad_output' | 'failed';

/** Messages are shown to the user, so they never contain keys or what the provider printed. */
export class ProviderError extends Error {
  readonly code: ProviderErrorCode;
  constructor(code: ProviderErrorCode, message: string) {
    super(message);
    this.code = code;
  }
}
