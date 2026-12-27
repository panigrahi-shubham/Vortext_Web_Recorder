// Groq, over its OpenAI-compatible web API. Used only when GROQ_API_KEY is set.
import { dataBlock, instructions } from './prompt';
import { ProviderError, type Availability, type LocatorProvider, type SuggestContext } from './types';

const ENDPOINT = 'https://api.groq.com/openai/v1/chat/completions';

export class GroqProvider implements LocatorProvider {
  readonly name = 'Groq';
  private readonly env: NodeJS.ProcessEnv;
  private readonly fetcher: typeof fetch;
  constructor(env: NodeJS.ProcessEnv, fetcher: typeof fetch = fetch) {
    this.env = env;
    this.fetcher = fetcher;
  }

  async isAvailable(): Promise<Availability> {
    if (!this.env.GROQ_API_KEY?.trim()) return { ok: false, reason: 'GROQ_API_KEY is not set' };
    if (!this.env.GROQ_MODEL?.trim()) return { ok: false, reason: 'GROQ_MODEL is not set' };
    return { ok: true };
  }

  async suggest(context: SuggestContext, signal: AbortSignal): Promise<string> {
    let response: Response;
    try {
      response = await this.fetcher(ENDPOINT, {
        method: 'POST',
        redirect: 'error',
        signal,
        headers: { 'content-type': 'application/json', authorization: `Bearer ${this.env.GROQ_API_KEY!.trim()}` },
        body: JSON.stringify({
          model: this.env.GROQ_MODEL!.trim(),
          temperature: 0,
          response_format: { type: 'json_object' },
          messages: [
            { role: 'system', content: instructions(context.strategies) },
            { role: 'user', content: dataBlock(context) },
          ],
        }),
      });
    } catch (error) {
      if (signal.reason instanceof ProviderError) throw signal.reason;
      throw new ProviderError('failed', 'could not be reached. Check the internet connection');
    }
    // The body of an error is not shown: it can repeat parts of the key.
    if (response.status === 429) throw new ProviderError('rate_limit', 'has reached its rate limit. Try again later');
    if (response.status === 401 || response.status === 403) throw new ProviderError('failed', 'refused the key in GROQ_API_KEY');
    if (response.status === 404) throw new ProviderError('failed', 'does not know the model in GROQ_MODEL');
    if (!response.ok) throw new ProviderError('failed', `answered with error ${response.status}`);
    try {
      const body = (await response.json()) as { choices?: { message?: { content?: unknown } }[] };
      const content = body.choices?.[0]?.message?.content;
      if (typeof content === 'string') return content;
    } catch {
      if (signal.reason instanceof ProviderError) throw signal.reason;
    }
    throw new ProviderError('bad_output', 'gave an answer Vortex cannot use');
  }
}
