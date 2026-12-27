// Settings of the AI help, from .env or the environment. AI is off unless the user turns it on.
import fs from 'node:fs';
import path from 'node:path';
import { ClaudeCliProvider } from './claude-cli';
import { CodexCliProvider } from './codex-cli';
import { GroqProvider } from './groq';
import type { LocatorProvider } from './types';

export const DEFAULT_ORDER = ['groq', 'claude', 'codex'] as const;
type ProviderId = (typeof DEFAULT_ORDER)[number];

/** NAME=value lines. Nothing is copied into process.env, so the keys do not reach the tests that Vortex runs. */
export function parseEnvFile(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const line of text.replace(/^\uFEFF/, '').split(/\r?\n/)) {
    const m = /^\s*(?:export\s+)?([A-Za-z_]\w*)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^#]*?))\s*(?:#.*)?$/.exec(line);
    if (m) out[m[1]] = m[2] ?? m[3] ?? m[4] ?? '';
  }
  return out;
}

export interface LocatorAiConfig {
  on: boolean;
  order: ProviderId[];
  env: NodeJS.ProcessEnv;
  problems: string[];
}

/** Read again for every request, so a change in .env works without a restart. A real environment variable wins. */
export function readConfig(root: string, processEnv: NodeJS.ProcessEnv = process.env): LocatorAiConfig {
  const file = path.join(root, '.env');
  const env = { ...(fs.existsSync(file) ? parseEnvFile(fs.readFileSync(file, 'utf8')) : {}), ...processEnv };
  const asked = (env.VORTEX_LOCATOR_AI_ORDER ?? '').split(',').map((s) => s.trim().toLowerCase()).filter(Boolean);
  const known = (id: string): id is ProviderId => (DEFAULT_ORDER as readonly string[]).includes(id);
  const problems = asked.filter((id) => !known(id)).map((id) => `VORTEX_LOCATOR_AI_ORDER: "${id}" is not known. Use ${DEFAULT_ORDER.join(', ')}.`);
  return {
    on: /^(?:on|true|1|yes)$/i.test((env.VORTEX_LOCATOR_AI ?? '').trim()),
    order: asked.length ? [...new Set(asked.filter(known))] : [...DEFAULT_ORDER],
    env,
    problems,
  };
}

/** null = AI is off. */
export function makeProviders(config: LocatorAiConfig): LocatorProvider[] | null {
  if (!config.on) return null;
  const make: Record<ProviderId, () => LocatorProvider> = {
    groq: () => new GroqProvider(config.env),
    claude: () => new ClaudeCliProvider(config.env),
    codex: () => new CodexCliProvider(config.env),
  };
  return config.order.map((id) => make[id]());
}
