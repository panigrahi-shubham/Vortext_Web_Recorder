// The benchmark itself: the planted faults fit the demo shop, and the counting is right.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { BUGS, plant } from '../../bench/shop/bugs';
import { CASES } from '../../bench/shop/cases';
import { score, type Results } from '../../bench/shop/report';
import { FIXTURE_ROOT } from '../../src/fixtures/server';

test('20 faults, each at exactly one place of the demo shop, each with one case', () => {
  assert.equal(BUGS.length, 20);
  for (const b of BUGS) { assert.equal(CASES.filter((c) => c.bug === b.id).length, 1, b.id); for (const e of b.edits) { const body = fs.readFileSync(path.join(FIXTURE_ROOT, e.file), 'utf8'); assert.notEqual(plant(e.file, body, [b]), body.replaceAll('\r\n', '\n'), b.id); } }
});

test('a case that complains about both shops proves nothing, and counts as a false alarm', () => {
  const r: Results = { proofs: [], sweep: [], reported: [], approvals: [], actions: 0, cases: CASES.flatMap((c) => (['clean', 'buggy'] as const).map((build) => ({ id: c.id, build, findings: c.id === 'total' ? ['the total is wrong'] : c.id === 'take-back' && build === 'buggy' ? ['still there'] : [], error: null, second_try: null, seconds: 1 }))) };
  const s = score(r), state = (id: string) => s.found.find((f) => f.bug.id === id)!.state;
  assert.deepEqual([state('total-too-low'), state('stays-in-cart'), state('sort-reversed'), s.alarms.length], ['no proof', 'found', 'missed', 1]);
});
