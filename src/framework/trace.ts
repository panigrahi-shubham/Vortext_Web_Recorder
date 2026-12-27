// Reads what the website itself did from a Playwright trace: script errors, server errors and failed
// requests. Failed runs already keep a trace, so saved tests need no change to be explained.
import fs from 'node:fs';
import zlib from 'node:zlib';

export interface SiteProblem {
  kind: 'server' | 'missing-page' | 'script' | 'request' | 'refused';
  /** One line a tester can read, e.g. "POST https://shop.test/api/pay answered 500 Internal Server Error". */
  text: string;
  status?: number;
  /** It came from the tested website, not from an ad, a counter or another company's script. */
  own: boolean;
  /** It happened after the last action before the failure, so it can explain the failure. */
  near: boolean;
}

export interface TraceFacts {
  problems: SiteProblem[];
  /** Address of the page when the test stopped, without its query. */
  pageUrl: string | null;
  browser: string | null;
  viewport: string | null;
}

const MAX_TRACE = 300 * 1024 * 1024;

/** Text files of a zip, by name. Only what a Playwright trace uses: stored or deflated entries, no zip64. */
export function zipTexts(file: string, wanted: (name: string) => boolean): Map<string, string> {
  if (fs.statSync(file).size > MAX_TRACE) throw new Error('The trace is too large to read.');
  const buf = fs.readFileSync(file);
  let end = buf.length - 22;
  while (end >= 0 && buf.readUInt32LE(end) !== 0x06054b50) end--;
  if (end < 0) throw new Error('Not a zip file.');
  const out = new Map<string, string>();
  let at = buf.readUInt32LE(end + 16);
  for (let left = buf.readUInt16LE(end + 10); left > 0 && buf.readUInt32LE(at) === 0x02014b50; left--) {
    const nameLength = buf.readUInt16LE(at + 28);
    const name = buf.toString('utf8', at + 46, at + 46 + nameLength);
    if (wanted(name)) {
      const local = buf.readUInt32LE(at + 42);
      const start = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28);
      const data = buf.subarray(start, start + buf.readUInt32LE(at + 20));
      out.set(name, (buf.readUInt16LE(at + 10) === 8 ? zlib.inflateRawSync(data, { maxOutputLength: MAX_TRACE }) : data).toString('utf8'));
    }
    at += 46 + nameLength + buf.readUInt16LE(at + 30) + buf.readUInt16LE(at + 32);
  }
  return out;
}

/** An address without user, query and fragment: those can hold tokens. */
export function plainUrl(url: string): string {
  try {
    const u = new URL(url);
    return u.host ? `${u.protocol}//${u.host}${u.pathname}` : url.split(/[?#]/)[0];
  } catch { return url.split(/[?#]/)[0]; }
}

function siteOf(url: string): string {
  let host = '';
  try { host = new URL(url).hostname; } catch { return ''; }
  if (/^[\d.]+$/.test(host) || host.includes(':')) return host;
  const parts = host.split('.');
  // example.co.uk, example.com.au
  const suffix = parts.length > 2 && parts[parts.length - 1].length === 2 && parts[parts.length - 2].length <= 3 ? 3 : 2;
  return parts.slice(-suffix).join('.');
}

const header = (list: { name: string; value: string }[] | undefined, name: string) => list?.find((h) => h.name.toLowerCase() === name)?.value ?? '';
// Actions that make a website do something. Typing is left out: the click before it is the more likely cause.
const ACTIONS = new Set(['goto', 'reload', 'goBack', 'goForward', 'click', 'dblclick', 'tap', 'press', 'check', 'uncheck', 'selectOption', 'setInputFiles', 'drop', 'dragAndDrop', 'dispatchEvent', 'keyboardPress', 'mouseClick', 'mouseUp']);

interface Seen { time: number; problem: Omit<SiteProblem, 'near' | 'own'>; url: string }

export function readTrace(file: string): TraceFacts {
  const texts = zipTexts(file, (name) => /^\d+-trace\.(trace|network)$/.test(name));
  const seen: Seen[] = [];
  const sites = new Set<string>();
  const actions: { id: string; time: number }[] = [];
  let failedAt = Infinity;
  let failedCall = '';
  let pageUrl: string | null = null;
  let pageTime = -1;
  let browser: string | null = null;
  let version: string | null = null;
  let viewport: string | null = null;
  const starts = new Map<string, number>();

  for (const [name, text] of texts) {
    for (const line of text.split('\n')) {
      if (!line) continue;
      if (line.startsWith('{"type":"frame-snapshot"')) {
        // whole pages are stored here: only the address is needed
        const url = /"frameUrl":"((?:[^"\\]|\\.)*)"/.exec(line);
        const time = Number(/"timestamp":([\d.]+)/.exec(line)?.[1] ?? -1);
        if (url && /"isMainFrame":true/.test(line) && time >= pageTime && /^(https?|file):/.test(url[1])) { pageUrl = url[1]; pageTime = time; }
        continue;
      }
      let e: any;
      try { e = JSON.parse(line); } catch { continue; }
      if (name.endsWith('.network')) {
        const s = e.snapshot;
        if (!s?.request?.url || !s.response) continue;
        const dest = header(s.request.headers, 'sec-fetch-dest');
        version ??= /(?:Chrome|Firefox|Version)\/(\d+)/.exec(header(s.request.headers, 'user-agent'))?.[1] ?? null;
        const url = String(s.request.url);
        const status = Number(s.response.status);
        const failure = String(s.response._failureText ?? '');
        if (dest === 'document' && /^https?:/.test(url)) sites.add(siteOf(url));
        // pictures, fonts and styles rarely break a test
        if (!['', 'empty', 'document', 'script', 'iframe'].includes(dest)) continue;
        const what = `${s.request.method} ${plainUrl(url)}`;
        const time = Number(s._monotonicTime ?? 0) + Math.max(0, Number(s.time) || 0);
        const add = (kind: SiteProblem['kind'], text: string) => seen.push({ time, url, problem: { kind, text, ...(status > 0 ? { status } : {}) } });
        if (status >= 500) add('server', `${what} answered ${status}${s.response.statusText ? ' ' + s.response.statusText : ''}`);
        else if (status === 401 || status === 403) add('refused', `${what} answered ${status}${s.response.statusText ? ' ' + s.response.statusText : ''}`);
        else if (status >= 400) add(dest === 'document' ? 'missing-page' : 'request', `${what} answered ${status}${s.response.statusText ? ' ' + s.response.statusText : ''}`);
        else if (failure && !/ERR_ABORTED|ERR_BLOCKED_BY_CLIENT|NS_BINDING_ABORTED|cancell?ed/i.test(failure)) add('request', `${what} got no answer (${failure})`);
        continue;
      }
      if (e.type === 'context-options') {
        browser ??= e.browserName ?? null;
        const v = e.options?.viewport;
        if (v?.width) viewport ??= `${v.width} x ${v.height}`;
      } else if (e.type === 'before') {
        starts.set(name + e.callId, e.startTime);
        if (ACTIONS.has(e.method)) actions.push({ id: name + e.callId, time: e.startTime });
      } else if (e.type === 'after' && e.error) {
        const time = starts.get(name + e.callId);
        if (time !== undefined && (failedAt === Infinity || time > failedAt)) { failedAt = time; failedCall = name + e.callId; }
      } else if (e.type === 'event' && e.method === 'pageError') {
        const error = e.params?.error?.error ?? {};
        const message = `${error.name && !String(error.message ?? '').startsWith(error.name) ? error.name + ': ' : ''}${error.message ?? e.params?.error?.value ?? 'unknown error'}`;
        const where = /(https?:\/\/[^\s)]+?):(\d+):\d+\)?/.exec(error.stack ?? '');
        seen.push({ time: e.time, url: where?.[1] ?? '', problem: { kind: 'script', text: `JavaScript error: ${message.split('\n')[0].slice(0, 300)}${where ? ` (${plainUrl(where[1])}:${where[2]})` : ''}` } });
      }
    }
  }
  if (pageUrl) sites.add(siteOf(pageUrl));
  // From the last action before the failing one: "Save" gets a 500, then the next click finds nothing.
  const before = actions.filter((a) => a.id !== failedCall && a.time <= failedAt).map((a) => a.time);
  const from = before.length ? Math.max(...before) : 0;
  const problems: SiteProblem[] = [];
  for (const s of seen.sort((a, b) => a.time - b.time)) {
    const near = s.time >= from;
    const known = problems.find((p) => p.text === s.problem.text);
    if (known) { known.near ||= near; continue; }
    problems.push({ ...s.problem, near, own: s.url ? sites.has(siteOf(s.url)) : false });
  }
  return { problems, pageUrl: pageUrl && plainUrl(pageUrl), browser: browser && version ? `${browser} ${version}` : browser, viewport };
}
