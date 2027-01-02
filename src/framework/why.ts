// "Why it failed": turns a failed run into a cause in plain words and a bug report to paste.
// Every rule matches text Playwright prints or something recorded in the trace. When nothing matches,
// the answer is "unknown", never a guess.
import fs from 'node:fs';
import path from 'node:path';
import { redact } from '../ai/assistant';
import { readTrace, type SiteProblem, type TraceFacts } from './trace';

export interface Cause {
  kind: 'site-unreachable' | 'server-error' | 'page-missing' | 'page-error' | 'signed-out' | 'page-crashed' | 'setup' | 'not-found' | 'ambiguous'
    | 'covered' | 'disabled' | 'different' | 'wrong-page' | 'picture' | 'slow' | 'unknown';
  title: string;
  hint: string;
  expected?: string;
  actual?: string;
}

export interface Why extends Cause {
  test: string;
  file: string;
  /** Recorded steps up to and including the failing one, as written in the test. */
  steps: string[];
  step: string | null;
  /** What the test noticed, when the cause is a problem of the website. */
  symptom?: string;
  /** Errors of the website during the test, nearest first. */
  site: string[];
  error: string;
  attempts: { failed: number; of: number };
  startedAt: string;
  /** Files of this failure, relative to the project. The trace can hold secrets. */
  screenshot?: string;
  video?: string;
  trace?: string;
  pageUrl: string | null;
  browser: string | null;
  viewport: string | null;
  /** Ready to paste into a bug tracker. */
  report: string;
}

const strip = (s: string) => s.replace(/\u001b\[[0-9;]*m/g, '');
/** The code around the failure belongs to other steps too, so words in it say nothing about the cause. */
const withoutCode = (s: string) => s.split('\n').filter((l) => !/^\s*(?:>\s*)?(?:\d+\s*)?\|/.test(l)).join('\n');
const SECRET_NAME = /PASSWORD|PASSWD|TOKEN|SECRET|(^|_)OTP($|_)|API_?KEY/i;

export function secretValues(env: NodeJS.ProcessEnv = process.env): string[] {
  return Object.entries(env).filter(([k, v]) => SECRET_NAME.test(k) && v && v.length >= 4).map(([, v]) => v!);
}

/** "getByRole('button', { name: 'Pay' })" -> button "Pay". Anything unusual stays as it is. */
export function plainTarget(locator: string): string {
  const last = /(?:^|\.)getBy(Role|Text|Label|Placeholder|TestId|AltText|Title)\((['"])((?:\\.|(?!\2).)*)\2(?:, \{([^}]*)\})?\)(?:\.(?:first|last)\(\)|\.nth\(\d+\))?$/.exec(locator.trim());
  if (!last) return locator.trim();
  const [, by, , value, options] = last;
  const text = value.replace(/\\(['"])/g, '$1');
  if (by === 'Role') {
    const name = /name: (?:'((?:\\.|[^'])*)'|"((?:\\.|[^"])*)"|(\/.*\/\w*))/.exec(options ?? '');
    return name ? `${text} "${(name[1] ?? name[2] ?? name[3]).replace(/\\(['"])/g, '$1')}"` : text;
  }
  return `${({ Text: 'text', Label: 'field', Placeholder: 'field', TestId: 'element', AltText: 'image', Title: 'element' } as Record<string, string>)[by]} "${text}"`;
}

/** The cause that Playwright's own message shows. */
export function readError(raw: string): Cause {
  const text = withoutCode(strip(raw));
  let m: RegExpExecArray | null;
  const locator = /^\s*Locator:\s*(.+)$/m.exec(text)?.[1] ?? /waiting for ((?:getBy|locator|frameLocator|page\.).+?)(?: to be \w+)?$/m.exec(text)?.[1];
  const target = locator ? plainTarget(locator) : 'the element';
  const value = (name: string) => new RegExp(`^\\s*${name}(?: \\w+)?:\\s*(.*)$`, 'm').exec(text)?.[1].trim();
  const expected = value('Expected');
  const received = value('Received');

  // text of the website itself can be part of a failed check, so words in it prove nothing
  const check = /^\s*(?:Error: )?expect\(/m.test(text);

  if (/Executable doesn't exist|npx playwright install/.test(text)) return { kind: 'setup', title: 'The test browser is not installed', hint: 'Run "npx playwright install chromium" in the project folder, then run the test again.' };
  if (/Cannot navigate to invalid URL/.test(text)) return { kind: 'setup', title: 'The website address is not set', hint: 'The test opens a relative address. Set BASE_URL to the address of the website and run again.' };
  if (!check && /SyntaxError|Cannot find module|ERR_MODULE_NOT_FOUND|ReferenceError: \w+ is not defined/.test(text)) return { kind: 'setup', title: 'The test file could not be loaded', hint: 'There is a mistake in the code or a file is missing, so no step ran. If you edited the code by hand, check the last change.' };
  if (!check && (m = /ENOENT[^\n]*'([^'\n]+)'/.exec(text))) return { kind: 'setup', title: 'A file the test needs is missing', hint: `Put the file in place and run again: ${m[1]}` };
  if (!check && (m = /\b(net::ERR_[A-Z_]+|NS_ERROR_[A-Z_]+)(?: at (\S+))?/.exec(text))) {
    const why = /NAME_NOT_RESOLVED|UNKNOWN_HOST/.test(m[1]) ? 'The address could not be found. Check its spelling, and the VPN if the site needs one.'
      : /INTERNET_DISCONNECTED|NETWORK_CHANGED|PROXY/.test(m[1]) ? 'This computer has no working network connection. Check the network, VPN or proxy.'
        : /CERT|SSL/.test(m[1]) ? 'The website\'s security certificate was not accepted.'
          : 'The website did not answer. Check that it is running and open the address in your own browser.';
    return { kind: 'site-unreachable', title: 'The website could not be opened', hint: why, actual: m[1] };
  }
  if (/Page crashed|Target crashed/.test(text)) return { kind: 'page-crashed', title: 'The browser page crashed', hint: 'Run the test again. If it crashes at the same step every time, report it to the developers.' };
  if ((m = /strict mode violation: (.+?) resolved to (\d+) elements/.exec(text))) return { kind: 'ambiguous', title: `${m[2]} elements match ${plainTarget(m[1])}`, hint: 'The test cannot know which one to use. Record this step again, or choose a more exact locator for it.', expected: 'one match', actual: `${m[2]} matches` };
  if (/A snapshot doesn't exist at/.test(text)) return { kind: 'picture', title: 'There was no reference picture yet', hint: 'This run saved the first picture. Look at it, then run the test again to compare against it.' };
  if ((m = /(\d+) pixels \(ratio [\d.]+ of all image pixels\) are different/.exec(text))) return { kind: 'picture', title: 'The page looks different from the reference picture', hint: 'Compare the pictures in the report. If the new look is correct, update the reference picture.', actual: `${m[1]} pixels differ` };
  if (/expect\([^)]*\)\.(?:not\.)?toHaveURL/.test(text)) {
    const login = /\/(?:log-?in|sign-?in|auth|sso)\b/i;
    if (received && login.test(received) && !login.test(expected ?? '')) return { kind: 'signed-out', title: 'The website asked to sign in', hint: 'The sign-in did not work or has expired. Check the test user and password, or save the login state again.', expected, actual: received };
    return { kind: 'wrong-page', title: 'A different page was open', hint: 'The step before this one did not lead where it did while recording. Look at the screenshot for a message on the page.', expected, actual: received };
  }
  if (/\.not\.toBeVisible|toBeHidden/.test(text)) return { kind: 'different', title: `${target[0].toUpperCase()}${target.slice(1)} was still on the page`, hint: 'It should have gone away. The page may be slow, or the step before did not work. Look at the screenshot.', expected: `${target} is gone`, actual: 'it was still visible' };
  // the element was there and something stopped the action
  if ((m = /<([a-z][\w-]*)[^\n]*?> (?:from [^\n]*? subtree )?intercepts pointer events/.exec(text))) return { kind: 'covered', title: `Something covered ${target}`, hint: 'A popup, banner or loading screen was in front of it. Look at the screenshot; add a step that closes it or waits until it is gone.', expected: `${target} can be clicked`, actual: 'it was covered by something else' };
  if (/element is not enabled/.test(text) || (/toBeEnabled/.test(text) && received === 'disabled')) return { kind: 'disabled', title: `${target[0].toUpperCase()}${target.slice(1)} stayed disabled`, hint: 'Something it needs may be missing, such as a required field. Compare the page in the screenshot with the recording.', expected: `${target} can be used`, actual: 'it stayed disabled' };
  if (/element\(s\) not found|waiting for (?:getBy|locator|frameLocator)/.test(text) && !/locator resolved to/.test(text)) return { kind: 'not-found', title: `${target[0].toUpperCase()}${target.slice(1)} was not on the page`, hint: 'Look at the screenshot. If the page is correct but this element changed, record the step again. If it only appears later, add a "Wait for" step.', expected: `${target} is on the page`, actual: 'it was not found' };
  if (/toBeVisible/.test(text) || /element is not visible/.test(text)) return { kind: 'not-found', title: `${target[0].toUpperCase()}${target.slice(1)} was hidden`, hint: 'It is part of the page but could not be seen. It may be inside a closed menu, or appear later. Look at the screenshot.', expected: `${target} is visible`, actual: 'it was hidden' };
  if (/page\.(?:goto|reload|waitForURL)[^\n]*Timeout/.test(text)) return { kind: 'slow', title: 'The page took too long to open', hint: 'Open the same address in your own browser. If it is slow there too, the website is slow or stuck.' };
  if (/toHaveCount/.test(text) && expected !== undefined && received !== undefined) return { kind: 'different', title: `A different number of items was found (${received} instead of ${expected})`, hint: 'The list changed, or it was not fully loaded. If the number depends on test data, use a check that does not count.', expected, actual: received };
  if (expected !== undefined && received !== undefined) return { kind: 'different', title: `A check found a different value${locator ? ` in ${target}` : ''}`, hint: 'If the new value is correct, update the check. If it is wrong, this is a bug in the website. If it changes every time, use a "contains" check.', expected, actual: received };
  if (/Test timeout of \d+ms exceeded/.test(text) || /Timeout \d+ms exceeded/.test(text)) return { kind: 'slow', title: 'The test ran out of time', hint: 'A step waited longer than allowed. Look at the screenshot to see what the page was doing.' };
  return { kind: 'unknown', title: 'The cause could not be found automatically', hint: 'Read the error text and look at the screenshot. The failing step shows where the test stopped.' };
}

/** Puts a problem of the website first, but only when it happened just before the failure. */
export function explain(raw: string, problems: SiteProblem[]): Cause & { symptom?: string } {
  const seen = readError(raw);
  if (!['not-found', 'different', 'disabled', 'wrong-page', 'slow', 'covered', 'unknown', 'signed-out'].includes(seen.kind)) return seen;
  const near = problems.filter((p) => p.near && p.own);
  const cause = near.find((p) => p.kind === 'server') ?? near.find((p) => p.kind === 'missing-page') ?? near.find((p) => p.kind === 'script');
  if (!cause || (seen.kind === 'signed-out' && cause.kind !== 'server')) return seen;
  const title = cause.kind === 'server' ? `The website's server returned an error (${cause.status})`
    : cause.kind === 'missing-page' ? `The page does not exist or could not be shown (${cause.status})`
      : 'The page had a JavaScript error';
  return {
    kind: cause.kind === 'server' ? 'server-error' : cause.kind === 'missing-page' ? 'page-missing' : 'page-error',
    title,
    hint: 'This happened just before the test failed, so the problem is probably in the website and not in the test. Report it to the developers.',
    ...(seen.expected !== undefined ? { expected: seen.expected } : {}),
    ...(seen.actual !== undefined ? { actual: seen.actual } : {}),
    symptom: seen.title,
  };
}

/** The numbered step comments of the test, down to the line that failed. */
export function stepsUntil(source: string, line: number): string[] {
  const lines = source.split(/\r?\n/).slice(0, line);
  let start = 0;
  lines.forEach((l, i) => { if (/^\s*test(?:\.only)?\s*\(/.test(l)) start = i; });
  return lines.slice(start).flatMap((l) => /^\s*\/\/ (\d+(?:-\d+)?\. .+)$/.exec(l)?.[1].trim() ?? []);
}

const bullet = (list: string[]) => list.map((s) => `- ${s}`).join('\n');

export function bugReport(w: Omit<Why, 'report'>): string {
  const number = w.step?.replace(/^\d+(?:-\d+)?\. /, '');
  const parts = [
    `Title: ${w.title}${number ? ` - ${number}` : ''}`,
    `What happened\n${w.title}.${w.symptom ? ` After that: ${w.symptom}.` : ''}`,
    w.steps.length ? `Steps to reproduce\n${w.steps.map((s, i) => s + (i === w.steps.length - 1 ? '   <-- failed here' : '')).join('\n')}` : '',
    w.expected !== undefined || w.actual !== undefined ? `Expected: ${w.expected ?? 'not recorded'}\nActual: ${w.actual ?? 'not recorded'}` : '',
    w.site.length ? `Errors from the website\n${bullet(w.site)}` : '',
    `Where\n${bullet([
      ...(w.pageUrl ? [`Page: ${w.pageUrl}`] : []),
      ...(w.browser ? [`Browser: ${w.browser}${w.viewport ? `, window ${w.viewport}` : ''}`] : []),
      `Test: ${w.test || w.file} (${w.file})`,
      ...(w.startedAt ? [`When: ${w.startedAt}`] : []),
      `Failed ${w.attempts.failed} of ${w.attempts.of} ${w.attempts.of === 1 ? 'try' : 'tries'} in this run`,
    ])}`,
    // never the trace: it holds cookies and everything that was typed
    w.screenshot || w.video ? `Please attach\n${bullet([w.screenshot, w.video].filter((f): f is string => !!f))}` : '',
    `Error text\n${w.error}`,
  ];
  return parts.filter(Boolean).join('\n\n') + '\n';
}

interface Result { status: string; startTime?: string; error?: { message?: string; stack?: string }; errors?: { message?: string; stack?: string }[]; attachments?: { name: string; path?: string }[] }
interface Suite { title: string; file?: string; specs?: { title: string; file: string; line: number; tests: { status: string; results: Result[] }[] }[]; suites?: Suite[] }

const NOTHING: TraceFacts = { problems: [], pageUrl: null, browser: null, viewport: null };

/** One explanation for each failed test of a run. `secrets` are removed from every text. */
export function whyFailed(root: string, runDir: string, output: string, secrets: string[] = secretValues()): Why[] {
  const clean = (s: string) => redact(s, secrets);
  const finish = (w: Omit<Why, 'report'>): Why => {
    // masked first, so the report is built from safe text only
    const safe = JSON.parse(JSON.stringify(w), (_key, v) => (typeof v === 'string' ? clean(v) : v)) as Omit<Why, 'report'>;
    return { ...safe, report: bugReport(safe) };
  };
  const bare = (file: string, message: string): Why => finish({ ...readError(message), test: '', file, steps: [], step: null, site: [], error: shorten(message), attempts: { failed: 1, of: 1 }, startedAt: '', pageUrl: null, browser: null, viewport: null });
  let report: { config?: { rootDir?: string }; suites?: Suite[]; errors?: { message?: string }[] };
  try { report = JSON.parse(fs.readFileSync(path.join(runDir, 'results.json'), 'utf8')); }
  // the project's own configuration may not write results here: the console text is all there is
  catch {
    const text = strip(output);
    const at = text.search(/^\s*(?:\w*Error|Error)\b.*$/m);
    return text.trim() ? [bare('', at < 0 ? text : text.slice(at))] : [];
  }
  const found: Why[] = [];
  const relative = (f: string) => { const r = path.relative(root, f); return r.startsWith('..') || path.isAbsolute(r) ? f : r.split(path.sep).join('/'); };
  const walk = (suite: Suite) => {
    for (const spec of suite.specs ?? []) for (const test of spec.tests) {
      if (test.status !== 'unexpected') continue;
      const last = test.results[test.results.length - 1];
      if (!last) continue;
      const errors = last.errors?.length ? last.errors : last.error ? [last.error] : [];
      const message = errors.map((e) => e.message ?? '').join('\n') || `The test ended as "${last.status}".`;
      const file = path.resolve(report.config?.rootDir ?? root, spec.file);
      let steps: string[] = [];
      const frame = errors.flatMap((e) => [...strip(`${e.stack ?? ''}\n${e.message ?? ''}`).matchAll(/((?:[A-Za-z]:)?[^\s():]+):(\d+):\d+\)?\s*$/gm)]).find((f) => path.resolve(f[1]) === file);
      if (frame) try { steps = stepsUntil(fs.readFileSync(file, 'utf8'), Number(frame[2])); } catch { /* the test was deleted meanwhile */ }
      const attached = (name: string) => last.attachments?.find((a) => a.name === name && a.path && fs.existsSync(a.path))?.path;
      const trace = attached('trace');
      const screenshot = attached('screenshot');
      const video = attached('video');
      let facts = NOTHING;
      if (trace) try { facts = readTrace(trace); } catch { /* the error text still explains something */ }
      const nearest = [...facts.problems].sort((a, b) => Number(b.near && b.own) - Number(a.near && a.own) || Number(b.own) - Number(a.own));
      found.push(finish({
        ...explain(message, facts.problems),
        test: spec.title, file: path.relative(root, file).split(path.sep).join('/'), steps, step: steps[steps.length - 1] ?? null,
        site: nearest.slice(0, 6).map((p) => p.text),
        error: shorten(message),
        attempts: { failed: test.results.filter((r) => !['passed', 'skipped'].includes(r.status)).length, of: test.results.length },
        startedAt: last.startTime ?? '',
        ...(screenshot ? { screenshot: relative(screenshot) } : {}), ...(video ? { video: relative(video) } : {}), ...(trace ? { trace: relative(trace) } : {}),
        pageUrl: facts.pageUrl, browser: facts.browser, viewport: facts.viewport,
      }));
    }
    for (const child of suite.suites ?? []) walk(child);
  };
  for (const suite of report.suites ?? []) walk(suite);
  if (!found.length) for (const e of report.errors ?? []) if (e.message) found.push(bare('', e.message));
  return found;
}

/** Playwright's message without the code excerpt and the long list of retries. */
function shorten(message: string): string {
  const lines = strip(message).split('\n').filter((l) => l.trim() && !/^\s*(?:>\s*)?\d+ \||^\s*\|\s*\^/.test(l) && !/^\s+at /.test(l));
  return lines.slice(0, 14).join('\n').slice(0, 1500);
}
