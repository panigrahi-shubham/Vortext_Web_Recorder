// What Vortex remembers about a website between sessions, in four files that a person can read and change:
//   business_rules.json  what must be true. Only the person puts something in.
//   past_bugs.json       faults that the person confirmed.
//   known_flaky.json     tests that passed and failed without a change. Written by verify_test.
//   screen_map.json      pages and elements that were seen. Says what exists, never what is right.
// They lie next to the tests, in tests/.vortex-memory/<website>, so a team can share them. No private data, no AI.
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { looksDynamic } from '../locators/rank';
import { routePattern } from '../suggest/suggest';
import type { PageNode, PageRead } from './collect';
import { AgentError } from './errors';
import { hasMask, idWords, mask, maskId, type MaskedNode } from './privacy';

export interface Rule { id: string; text: string; screen: string | null; added: string }
export interface Bug { id: string; title: string; screen: string | null; expected: string; actual: string; expected_from: string; test: string | null; status: 'open' | 'fixed'; found: string }
export interface Flaky { test: string; times: number; first: string; last: string; why: string; /** Verified again after the last time. */ stable_since: string | null }
export type ItemKind = 'button' | 'field' | 'switch' | 'select' | 'text';
export interface Item { kind: ItemKind; by: 'id' | 'name'; /** Numbers in an id often belong to the data, so they are kept as "#". */ value: string; name: string; /** Several on one page, such as rows. */ many?: true; states: string[]; /** What kind of field it is. */ type?: string }
export interface KnownScreen { name: string; first_seen: string; last_seen: string; conditions: string[]; items: Item[] }

const FILES = { business_rules: 'rules', past_bugs: 'bugs', known_flaky: 'tests', screen_map: 'screens' } as const;
export type Topic = keyof typeof FILES;
export const TOPICS = Object.keys(FILES) as Topic[];
const ABOUT: Record<Topic, string> = {
  business_rules: 'What must be true on this website. Tests may take expected results from here. You can add a line by hand: { "text": "..." }.',
  past_bugs: 'Faults that a person confirmed. Vortex uses them to suggest cases.',
  known_flaky: 'Tests that passed and failed without a change of the website. Written by verify_test.',
  screen_map: 'Pages and elements that Vortex has seen. It says what exists, not what is right.',
};
const MAX_SCREENS = 200, MAX_ITEMS = 300;
const today = () => new Date().toISOString().slice(0, 10);
const oneLine = (s: string) => s.replace(/\s+/g, ' ').trim();
const idOf = (kind: string, s: string) => `${kind}-${createHash('sha1').update(oneLine(s).toLowerCase()).digest('hex').slice(0, 8)}`;
export const plainId = (id: string) => id.replace(/\d+/g, '#');

/** Writes a file so that a crash never leaves half of it. */
export function writeWhole(file: string, data: string | Buffer): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const temporary = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(temporary, data);
  fs.renameSync(temporary, file);
}

/** "http://127.0.0.1:4900/x" -> "127.0.0.1_4900" */
export const siteOf = (url: string): string => new URL(url).host.toLowerCase().replace(/[^a-z0-9.-]/g, '_') || 'local-file';

export function createMemory(testsDir: string) {
  const file = (site: string, topic: Topic) => {
    if (!/^[a-z0-9][a-z0-9._-]*$/.test(site)) throw new AgentError('BAD_INPUT', 'This is not the name of a website.');
    return path.join(testsDir, '.vortex-memory', site, `${topic}.json`);
  };
  function read<T>(site: string, topic: Topic): T[] {
    const from = file(site, topic);
    let raw: string, data: Record<string, unknown>;
    try { raw = fs.readFileSync(from, 'utf8'); } catch { return []; }
    // A slip of a person's hand must not cost them what they wrote.
    try { data = JSON.parse(raw.replace(/^\uFEFF/, '')) as Record<string, unknown>; } catch (e) { throw new AgentError('MEMORY_BROKEN', `${from} is not valid JSON (${(e as Error).message.slice(0, 120)}). Ask the person to correct it. Vortex does not write over it.`); }
    const list = data?.[FILES[topic]];
    if (!Array.isArray(list)) throw new AgentError('MEMORY_BROKEN', `${from} has no list "${FILES[topic]}". Ask the person to correct it. Vortex does not write over it.`);
    return list.filter((x) => x && typeof x === 'object') as T[];
  }
  const write = (site: string, topic: Topic, list: unknown[]) => writeWhole(file(site, topic), JSON.stringify({ about: ABOUT[topic], [FILES[topic]]: list }, null, 2) + '\n');
  const str = (v: unknown) => (typeof v === 'string' && v.trim() ? oneLine(v) : null);

  const rules = (site: string): Rule[] => read<Partial<Rule>>(site, 'business_rules').flatMap((r) => { const text = str(r.text); return text ? [{ id: str(r.id) ?? idOf('rule', text), text, screen: str(r.screen), added: str(r.added) ?? '' }] : []; });
  const bugs = (site: string): Bug[] => read<Partial<Bug>>(site, 'past_bugs').flatMap((b) => { const title = str(b.title); return title ? [{ id: str(b.id) ?? idOf('bug', title), title, screen: str(b.screen), expected: str(b.expected) ?? '', actual: str(b.actual) ?? '', expected_from: str(b.expected_from) ?? '', test: str(b.test), status: b.status === 'fixed' ? 'fixed' as const : 'open' as const, found: str(b.found) ?? '' }] : []; });
  const flaky = (site: string): Flaky[] => read<Flaky>(site, 'known_flaky').filter((f) => typeof f.test === 'string');
  const screens = (site: string): KnownScreen[] => read<KnownScreen>(site, 'screen_map').filter((s) => typeof s.name === 'string').map((s) => ({ ...s, conditions: Array.isArray(s.conditions) ? s.conditions : [], items: Array.isArray(s.items) ? s.items.filter((i) => typeof i?.value === 'string').map((i) => ({ ...i, name: String(i.name ?? i.value), states: Array.isArray(i.states) ? i.states : [] })) : [] }));

  return {
    file, rules, bugs, flaky, screens,
    makeRule: (text: string, screen: string | null): Rule => ({ id: idOf('rule', mask(text)), text: oneLine(mask(text)), screen: screen && oneLine(mask(screen)), added: today() }),
    makeBug: (b: Omit<Bug, 'id' | 'found' | 'status'>): Bug => { const c = (s: string) => oneLine(mask(s)); return { id: idOf('bug', c(b.title)), title: c(b.title), screen: b.screen && c(b.screen), expected: c(b.expected), actual: c(b.actual), expected_from: b.expected_from, test: b.test, status: 'open', found: today() }; },
    putRule(site: string, r: Rule) { write(site, 'business_rules', [...rules(site).filter((x) => x.id !== r.id), r]); },
    putBug(site: string, b: Bug) { write(site, 'past_bugs', [...bugs(site).filter((x) => x.id !== b.id), b]); },
    drop(site: string, id: string) {
      if (rules(site).some((r) => r.id === id)) write(site, 'business_rules', rules(site).filter((r) => r.id !== id));
      else if (bugs(site).some((b) => b.id === id)) write(site, 'past_bugs', bugs(site).filter((b) => b.id !== id));
    },
    /** After verify_test. A stable result does not remove the entry: what was flaky once may be so again. */
    sawTest(site: string, test: string, flakyBecause: string | null) {
      const all = flaky(site), old = all.find((f) => f.test === test);
      if (!flakyBecause) { if (old && !old.stable_since) write(site, 'known_flaky', all.map((f) => (f === old ? { ...f, stable_since: today() } : f))); return; }
      write(site, 'known_flaky', [...all.filter((f) => f !== old), { test, times: (old?.times ?? 0) + 1, first: old?.first ?? today(), last: today(), why: oneLine(mask(flakyBecause)).slice(0, 400), stable_since: null } satisfies Flaky]);
    },
    /** Adds what is on the page now. Writes only when there is something new. */
    sawScreen(site: string, now: KnownScreen) {
      const all = screens(site), old = all.find((s) => s.name === now.name), next = old ? merge(old, now) : now;
      if (old && JSON.stringify(old) === JSON.stringify(next)) return;
      write(site, 'screen_map', [...all.filter((s) => s !== old), next].sort((a, b) => a.name.localeCompare(b.name)).slice(0, MAX_SCREENS));
    },
  };
}
export type Memory = ReturnType<typeof createMemory>;

const union = (a: string[], b: string[]) => [...new Set([...a, ...b])].sort();
export const keyOf = (i: { by: string; value: string }) => `${i.by}|${i.value}`;
function merge(a: KnownScreen, b: KnownScreen): KnownScreen {
  const items = new Map(a.items.map((i) => [keyOf(i), i]));
  for (const i of b.items) { const o = items.get(keyOf(i)); items.set(keyOf(i), o ? { ...o, ...(o.many || i.many ? { many: true as const } : {}), states: union(o.states, i.states) } : i); }
  return { ...a, last_seen: b.last_seen, conditions: union(a.conditions, b.conditions), items: [...items.values()].slice(0, MAX_ITEMS) };
}

/** A name that stays the same when the data on the page changes: "/orders/:id". */
export const screenName = (url: string): string => { try { return maskId(decodeURI(routePattern(url))).replace(/^\/index\.html?$/, '/'); } catch { return 'page'; } };

export function screenSeen(read: PageRead, masked: MaskedNode[], conditions: string[]): KnownScreen {
  const items = new Map<string, Item>();
  for (const n of read.nodes) {
    const kind: ItemKind | null = n.kind === 'button' || n.kind === 'link' ? 'button' : n.kind === 'field' ? 'field' : n.kind === 'select' ? 'select' : n.kind === 'check' ? 'switch' : n.testId && n.text ? 'text' : null;
    if (!kind) continue;
    const words = masked[n.id].name || (kind === 'text' ? '' : masked[n.id].text || masked[n.id].placeholder), fits = !!words && words.length <= 60 && !hasMask(words) && !looksDynamic(words);
    const by = n.testId ? 'id' : 'name', value = n.testId ? plainId(n.testId) : words;
    if (!value || by === 'name' && !fits || hasMask(maskId(value))) continue;
    // The words of a result are what the website shows now. They are not kept, so that nobody takes them for right.
    const name = kind !== 'text' && fits ? words : idWords(value) || value;
    const states = [...(kind === 'text' ? [] : [n.disabled ? 'disabled' : 'enabled']), ...(n.checked !== null ? [n.checked ? 'on' : 'off'] : []), ...(kind === 'field' ? [n.filled ? 'filled' : 'empty'] : [])];
    const k = keyOf({ by, value }), old = items.get(k);
    items.set(k, old ? { ...old, many: true, states: union(old.states, states) } : { kind, by, value, name, states: states.sort(), ...(kind === 'field' ? { type: typeOf(n) } : {}) });
  }
  return { name: screenName(read.url), first_seen: today(), last_seen: today(), conditions: [...conditions].sort(), items: [...items.values()].slice(0, MAX_ITEMS) };
}
const typeOf = (n: PageNode) => (n.secret ? 'password' : `${idWords(n.code)} ${idWords(n.placeholder)}`.trim().slice(0, 80));
