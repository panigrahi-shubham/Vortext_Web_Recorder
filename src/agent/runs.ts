// Writing, running and verifying tests for the connected AI. Uses the same generator, runner and explanations as the panel.
import fs from 'node:fs';
import path from 'node:path';
import { generate } from '../codegen';
import { buildModel } from '../codegen/model';
import { envVarName } from '../codegen/naming';
import { runDirectory } from '../framework/history';
import { runTests } from '../framework/runner';
import { secretValues } from '../framework/why';
import { parseEnvFile } from '../locator-ai/config';
import type { GenerateOptions, Step } from '../types';
import { AgentError } from './errors';
import { writeWhole } from './memory';
import type { Outcome } from './verify';

interface Result { attachments?: { name: string; contentType?: string; path?: string }[]; annotations?: { type: string; description?: string }[]; duration?: number }
/** What a run left behind: pictures, notes about second locators, and how long the tests took. */
export function readResults(directory: string): { pictures: string[]; fallbacks: string[]; seconds: number } {
  const pictures: string[] = [], fallbacks = new Set<string>();
  let ms = 0;
  try {
    const report = JSON.parse(fs.readFileSync(path.join(directory, 'results.json'), 'utf8')) as { suites?: unknown[] };
    const walk = (suites: any[]) => { for (const s of suites) { for (const spec of s.specs ?? []) for (const t of spec.tests ?? []) {
      for (const n of t.annotations ?? []) if (n.type === 'fallback locator' && n.description) fallbacks.add(n.description);
      for (const r of (t.results ?? []) as Result[]) {
        ms += r.duration ?? 0;
        for (const n of r.annotations ?? []) if (n.type === 'fallback locator' && n.description) fallbacks.add(n.description);
        for (const a of r.attachments ?? []) if (a.contentType === 'image/png' && a.path && fs.existsSync(a.path)) pictures.push(a.path);
      }
    } walk(s.suites ?? []); } };
    walk(report.suites ?? []);
  } catch { /* the configuration of the project may not write results here */ }
  return { pictures, fallbacks: [...fallbacks], seconds: Math.round(ms / 100) / 10 };
}

/** TEST_... and VORTEX_SECRET_... values from the file .env: they reach the tests, and never the AI. */
export function secretsFrom(root: string): Record<string, string> {
  let text = '';
  try { text = fs.readFileSync(path.join(root, '.env'), 'utf8'); } catch { /* no file */ }
  return Object.fromEntries(Object.entries(parseEnvFile(text)).filter(([k, v]) => /^(?:TEST|VORTEX_SECRET)_/.test(k) && v));
}

/** Names of the secret values that the steps need, with the value typed while recording, if any. */
export const secretsOf = (steps: Step[], options: GenerateOptions): { name: string; value: string }[] => [...buildModel(steps, options).secretSteps].map(([key, step]) => ({ name: envVarName(key), value: step.value ?? '' }));

export const waitFor = async <T>(p: Promise<T>, ms: number): Promise<T | null> => { let timer: NodeJS.Timeout | undefined; return Promise.race([p, new Promise<null>((done) => { timer = setTimeout(() => done(null), ms); })]).finally(() => clearTimeout(timer)); };

/** Runs one test file, as the person would, and keeps it in the history. */
export async function runSaved(root: string, file: string, env: Record<string, string>): Promise<Outcome> {
  const secrets = Object.values(env), r = await runTests(root, { file: path.relative(root, file) }, undefined, secrets, env);
  const folder = r.runId ? runDirectory(root, r.runId) : root, seen = r.runId ? readResults(folder) : { pictures: [], fallbacks: [], seconds: 0 };
  return { status: !r.runId ? 'error' : r.code ? 'failed' : 'passed', summary: r.runId ? '' : r.output.trim().split('\n').slice(0, 6).join(' ').slice(0, 600), why: r.why?.[0] ?? null, folder, ...seen };
}

/** Everything that verify_test leaves on the disk while it runs, and how it goes away again. */
export function verification(root: string, id: string, directory: string, name: string, options: GenerateOptions, env: Record<string, string>) {
  const config = ['ts', 'js', 'mjs', 'cjs'].map((e) => `playwright.config.${e}`).find((f) => fs.existsSync(path.join(root, f)));
  if (!config) throw new AgentError('NO_PROJECT', 'There is no Playwright configuration in this folder. Ask the person to run "vortex-qa init" there first.');
  const temp = path.join(root, 'tests', `.${id}`), wrapper = path.join(root, `.${id}.config.ts`), reports = path.join(root, 'reports', 'verify', id);
  let n = 0;
  // The same configuration, with a picture of every result and without a second try.
  fs.writeFileSync(wrapper, `import base from './${config.replace(/\.ts$/, '')}';\nconst proof = { screenshot: 'on' as const };\nexport default { ...base, retries: 0, use: { ...base.use, ...proof }, projects: base.projects?.map((p) => ({ ...p, retries: 0, use: { ...p.use, ...proof } })) };\n`);
  return {
    async run(steps: Step[] | null): Promise<Outcome> {
      let file = path.join(directory, 'specs', `${name}.spec.ts`);
      if (steps) {
        const copy = path.join(temp, name);
        fs.rmSync(copy, { recursive: true, force: true });
        for (const f of generate(steps, options).files) writeWhole(path.join(copy, f.path), f.content);
        if (fs.existsSync(path.join(directory, 'assets'))) fs.cpSync(path.join(directory, 'assets'), path.join(copy, 'assets'), { recursive: true });
        file = path.join(copy, 'specs', `${name}.spec.ts`);
      }
      const folder = path.join(reports, `run-${++n}`);
      fs.mkdirSync(folder, { recursive: true });
      const r = await runTests(root, { file: path.relative(root, file) }, undefined, [...secretValues(), ...Object.values(env)], env, { directory: folder, config: wrapper });
      fs.writeFileSync(path.join(folder, 'output.log'), r.output);
      const ran = fs.existsSync(path.join(folder, 'results.json'));
      return { status: !ran ? 'error' : r.code ? 'failed' : 'passed', summary: ran ? '' : `The test did not run: ${r.output.trim().split('\n').slice(0, 6).join(' ').slice(0, 600)}`, why: r.why?.[0] ?? null, folder, ...readResults(folder) };
    },
    reports,
    clean() { for (const f of [temp, wrapper]) fs.rmSync(f, { recursive: true, force: true }); },
  };
}
/** Left over when Vortex was ended in the middle of a verification. */
export function sweep(root: string): void {
  const old = (f: string) => { try { return Date.now() - fs.statSync(f).mtimeMs > 3600_000; } catch { return false; } };
  for (const dir of [root, path.join(root, 'tests')]) { let names: string[] = []; try { names = fs.readdirSync(dir); } catch { continue; } for (const f of names) if (/^\.verify-[a-z0-9-]+(?:\.config\.ts)?$/.test(f) && old(path.join(dir, f))) fs.rmSync(path.join(dir, f), { recursive: true, force: true }); }
}
