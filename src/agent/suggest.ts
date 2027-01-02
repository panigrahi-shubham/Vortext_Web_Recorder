// suggest_cases: what no saved test covers on a page, and which old faults are like it. Facts and gaps for the
// connected AI to turn into cases. Fixed rules, no AI, and never an expected result.
import path from 'node:path';
import { loadRecording } from '../commands/recording';
import { discoverModules, moduleDirectory } from '../framework/modules';
import { listRecordings } from '../framework/saving';
import { ASSERTING } from './verify';
import type { LocatorChain, Step, TargetRef } from '../types';
import { CONDITIONS } from './conditions';
import { keyOf, plainId, siteOf, type Bug, type Flaky, type Item, type KnownScreen, type Rule } from './memory';
import { idWords } from './privacy';

export interface SavedTest { test: string; steps: Step[] }

/** Saved tests that open this website. */
export function testsOf(root: string, site: string, limit = 500): SavedTest[] {
  const out: SavedTest[] = [];
  for (const module of discoverModules(root)) for (const r of listRecordings(root, module)) {
    if (out.length >= limit) return out;
    try {
      const { steps } = loadRecording(path.join(moduleDirectory(root, module), r.name, 'recordings', `${r.name}.recording.json`));
      if (siteOf(steps[0]?.value ?? steps[0]?.page.url ?? '') === site) out.push({ test: `${module}/${r.name}`, steps });
    } catch { /* a recording that cannot be read covers nothing */ }
  }
  return out;
}

/** Everything a locator points at, the way the screen map writes it. */
const keysOfChain = (c: LocatorChain | undefined): string[] => (c?.parts ?? []).flatMap((p) => (p.kind === 'testId' ? [keyOf({ by: 'id', value: plainId(p.value) })] : p.kind === 'role' ? (typeof p.name === 'string' ? [keyOf({ by: 'name', value: p.name })] : []) : 'value' in p && typeof p.value === 'string' ? [keyOf({ by: 'name', value: p.value })] : []));
function keysOf(t: TargetRef | null | undefined): string[] {
  if (!t) return [];
  return [...new Set([...keysOfChain(t.chain), ...(t.testId ? [keyOf({ by: 'id', value: plainId(t.testId) })] : []), ...[t.name, t.label, t.placeholder].flatMap((n) => (n ? [keyOf({ by: 'name', value: n })] : []))])];
}

interface Try { what: string; done: (v: string) => boolean; needs?: RegExp }
const num = (v: string) => (/^-?\d+(?:\.\d+)?$/.test(v.trim()) ? Number(v) : null);
const EMAIL = /e-?mail/, PHONE = /phone|mobile/, NUMBER = /qty|quantity|amount|price|count|number of|stock|limit|percent|discount|moq/, PASSWORD = /password|passcode/, CODE = /\botp\b|\bpin\b|verification code/, SEARCH = /search|find/, TAX = /gstin?|\bpan\b|ifsc/, COUPON = /coupon|promo|voucher/;
const TRIES: Try[] = [
  { what: 'empty', done: (v) => v === '' },
  { what: 'only spaces', done: (v) => v !== '' && !v.trim() },
  { what: 'very long (300 letters)', done: (v) => v.length >= 200 },
  { what: 'signs such as \' " < > &', done: (v) => /['"<>&]/.test(v) },
  { needs: EMAIL, what: 'an email without @', done: (v) => !!v.trim() && !v.includes('@') },
  { needs: EMAIL, what: 'an email with a space before or after it', done: (v) => v.includes('@') && v !== v.trim() },
  { needs: EMAIL, what: 'an email in capital letters', done: (v) => v.includes('@') && /[A-Z]/.test(v) },
  { needs: PHONE, what: 'one digit too few', done: (v) => /^\d{9}$/.test(v) },
  { needs: PHONE, what: 'one digit too many', done: (v) => /^\d{11}$/.test(v) },
  { needs: PHONE, what: 'letters in the number', done: (v) => /\d/.test(v) && /[a-z]/i.test(v) },
  { needs: NUMBER, what: '0', done: (v) => num(v) === 0 },
  { needs: NUMBER, what: 'a negative number', done: (v) => (num(v) ?? 0) < 0 },
  { needs: NUMBER, what: 'a decimal number', done: (v) => /^\d+\.\d+$/.test(v) },
  { needs: NUMBER, what: 'a very large number', done: (v) => (num(v) ?? 0) >= 100_000 },
  { needs: NUMBER, what: 'the limits from the rules: just below, exactly, and just above', done: () => false },
  { needs: PASSWORD, what: 'a wrong password', done: () => false },
  { needs: CODE, what: 'a wrong code', done: () => false },
  { needs: CODE, what: 'too few digits', done: (v) => /^\d{1,3}$/.test(v) },
  { needs: TAX, what: 'a wrong format', done: () => false },
  { needs: COUPON, what: 'an unknown code', done: () => false },
  { needs: COUPON, what: 'small letters', done: (v) => /[a-z]/.test(v) },
  { needs: SEARCH, what: 'words that find nothing', done: () => false },
  { needs: SEARCH, what: 'a part of a word', done: () => false },
];

/** A test may find a control by its words although it has an id. */
const aliases = (i: Item) => [keyOf(i), ...(i.kind === 'text' ? [] : [keyOf({ by: 'name', value: i.name })])];

const NOISE = new Set('a an and are as at be button by can do error field for from has have id in input is it label link list must no not of on or page screen shown shows text than that the then this title to user view when with'.split(' '));
export const wordsOf = (...s: (string | null | undefined)[]): Set<string> => new Set(s.flatMap((x) => idWords((x ?? '').replace(/\//g, ' ')).split(' ')).map((w) => w.replace(/(?<=\w{3})s$/, '')).filter((w) => w.length > 2 && !NOISE.has(w)));
const shared = (a: Set<string>, b: Set<string>) => [...a].filter((w) => b.has(w));
const sameScreen = (a: string | null, b: string) => !!a && a.trim().toLowerCase() === b.toLowerCase();

export interface SuggestInput { screen: KnownScreen; tests: SavedTest[]; rules: Rule[]; bugs: Bug[]; flaky: Flaky[] }

export function suggest(o: SuggestInput) {
  const { screen } = o;
  const acted = new Set<string>(), checked = new Set<string>(), typed = new Map<string, { values: string[]; secret: boolean }>(), touching = new Set<string>(), cited = new Set<string>();
  const here = new Set(screen.items.map(keyOf));
  for (const t of o.tests) for (const s of t.steps) {
    const asserts = ASSERTING.has(s.kind), keys = keysOf(s.assertion?.target ?? s.target);
    if (keys.some((k) => here.has(k) && k.startsWith('id|'))) touching.add(t.test);
    for (const id of (s.comment ?? '').match(/\brule-[0-9a-f]{8}\b/g) ?? []) cited.add(id);
    for (const k of keys) {
      (asserts ? checked : acted).add(k);
      if (s.kind !== 'fill') continue;
      const v = typed.get(k) ?? typed.set(k, { values: [], secret: false }).get(k)!;
      if (s.secret) v.secret = true; else v.values.push(s.value ?? '');
    }
    for (const g of s.suggestions) if (g.accepted) for (const k of keysOf(g.assertion.target)) checked.add(k);
  }
  const element = (i: Item) => ({ by: i.by, value: i.value, name: i.name, ...(i.many ? { many: true } : {}) });
  const untested = screen.items.flatMap((i): (ReturnType<typeof element> & { kind: Item['kind']; gap: string })[] => {
    const used = (set: Set<string>) => aliases(i).some((k) => set.has(k));
    if (i.kind === 'text') return used(checked) ? [] : [{ ...element(i), kind: i.kind, gap: 'no test checks it' }];
    if (used(acted)) return [];
    return [{ ...element(i), kind: i.kind, gap: used(checked) ? 'checked, but no test uses it' : 'no test uses it' }];
  });
  const inputs = screen.items.filter((i) => i.kind === 'field').map((i) => {
    const words = `${idWords(i.value)} ${i.name.toLowerCase()} ${i.type ?? ''}`, all = aliases(i).flatMap((k) => typed.get(k) ?? []), values = all.flatMap((t) => t.values);
    return { ...element(i), tested_values: values.length + (all.some((t) => t.secret) ? 1 : 0), not_tested: TRIES.filter((x) => (!x.needs || x.needs.test(words)) && !values.some(x.done)).map((x) => x.what) };
  }).filter((i) => i.not_tested.length);
  const states = [
    ...CONDITIONS.filter((c) => !screen.conditions.includes(c)).map((c) => ({ state: c.replace('_', ' '), gap: 'this page was never looked at in this state', how: `set_condition ${c}` })),
    ...screen.items.filter((i) => i.kind === 'switch' && i.states.includes('on') !== i.states.includes('off')).map((i) => ({ state: `"${i.name}" ${i.states.includes('on') ? 'off' : 'on'}`, gap: 'never seen this way' })),
    ...screen.items.filter((i) => i.kind !== 'text' && !i.many && i.states.includes('disabled') && !i.states.includes('enabled')).map((i) => ({ state: `"${i.name}" enabled`, gap: 'only seen disabled: find out what enables it' })),
    ...(screen.items.some((i) => i.many) ? [{ state: 'the list without entries', gap: 'Vortex cannot see whether this was tested' }, { state: 'the list with one entry, and with very many', gap: 'Vortex cannot see whether this was tested' }] : []),
  ];
  const mine = wordsOf(screen.name, ...screen.items.flatMap((i) => [i.name, i.by === 'id' ? i.value : ''])), kinds = wordsOf(screen.name, ...screen.items.filter((i) => i.kind !== 'text').map((i) => i.value));
  const near = <T extends { screen: string | null }>(list: T[], words: (x: T) => Set<string>, least: number) => list.map((x) => { const same = sameScreen(x.screen, screen.name), common = shared(words(x), mine); return { x, same, common, score: (same ? 10 : 0) + common.length + shared(words(x), kinds).length / 2 }; })
    .filter((r) => r.same || r.common.length >= least).sort((a, b) => b.score - a.score);
  const why = (r: { same: boolean; common: string[] }) => [r.same ? 'the same page' : '', r.common.length ? `the same words: ${r.common.slice(0, 5).join(', ')}` : ''].filter(Boolean).join('; ');
  const similar = near(o.bugs, (b) => wordsOf(b.title, b.expected, b.actual, b.screen), 2).slice(0, 8).map((r) => ({ id: r.x.id, title: r.x.title, screen: r.x.screen, expected: r.x.expected, actual: r.x.actual, status: r.x.status, test: r.x.test, similar_because: why(r) }));
  const rules = near(o.rules, (x) => wordsOf(x.text, x.screen), 1).slice(0, 20).map((r) => ({ id: r.x.id, text: r.x.text, has_test: cited.has(r.x.id), fits_because: why(r) }));
  return {
    untested_elements: untested.slice(0, 60), ...(untested.length > 60 ? { more_untested_elements: untested.length - 60 } : {}),
    untested_inputs: inputs.slice(0, 30), untested_states: states.slice(0, 30), similar_past_bugs: similar, business_rules: rules,
    known_flaky: o.flaky.filter((f) => touching.has(f.test) && !f.stable_since).map((f) => ({ test: f.test, times: f.times, last: f.last, why: f.why })),
    tests_on_this_page: [...touching].sort().slice(0, 50),
  };
}
