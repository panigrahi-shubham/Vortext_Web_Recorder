// Counts the results of the benchmark. No browser here, so that the counting can be tested.
import { BUGS } from './bugs';
import { CASES, KNOWN } from './cases';

export type Build = 'clean' | 'buggy';
export interface CaseResult { id: string; build: Build; findings: string[]; error: string | null; /** Why the first try stopped, when a second one was needed. */ second_try: string | null; seconds: number }
export interface ProofResult { name: string; build: Build; bug: string; verdict: string; reasons: string[]; runs: number; seconds: number }
export interface Results { cases: CaseResult[]; proofs: ProofResult[]; sweep: { page: string; findings: string[]; error?: string }[]; reported: { build: Build; what: string }[]; approvals: string[]; actions: number }
export interface Meta { date: string; where: string; vortex: string; seconds: number }

const known = (what: string) => KNOWN.some((k) => k.shows.test(what)), sureness = (what: string) => (/\(maybe\)|NEVER_STANDS_STILL/.test(what) ? 'maybe' : 'yes');
export function score(r: Results) {
  const of = (id: string, build: Build) => r.cases.find((c) => c.id === id && c.build === build);
  const found = BUGS.map((b) => {
    const c = CASES.find((x) => x.bug === b.id)!, buggy = of(c.id, 'buggy'), clean = of(c.id, 'clean'), fits = (f: string) => !c.shows || c.shows.test(f);
    const hits = (buggy?.findings ?? []).filter(fits), before = (clean?.findings ?? []).filter(fits);
    // A case that also complains about the original shop proves nothing.
    const state = !buggy || buggy.error ? 'not run' : !clean || clean.error ? 'no comparison' : !hits.length ? 'missed' : before.length ? 'no proof' : 'found';
    return { bug: b, state, finding: hits[0] ?? buggy?.error ?? clean?.error ?? null };
  });
  const alarms: { where: string; what: string; sure: string }[] = [], add = (where: string, what: string) => { if (!known(what) && !alarms.some((a) => a.what === what)) alarms.push({ where, what, sure: sureness(what) }); };
  for (const c of r.cases) if (c.build === 'clean' || !CASES.find((x) => x.id === c.id)!.bug) for (const f of c.findings) add(`${c.id}, ${c.build === 'clean' ? 'original shop' : 'shop with the faults'}`, f);
  for (const s of r.sweep) for (const f of s.findings) add(`${s.page}, original shop`, f);
  for (const f of r.reported) if (f.build === 'clean') add('while working, original shop', f.what);
  const all = [...r.sweep.flatMap((s) => s.findings), ...r.cases.filter((c) => c.build === 'clean').flatMap((c) => c.findings)], real = KNOWN.filter((k) => all.some((f) => k.shows.test(f)));
  const clean = r.proofs.filter((p) => p.build === 'clean'), buggy = r.proofs.filter((p) => p.build === 'buggy');
  return {
    found, alarms, real, tests: { written: clean.length, verified: clean.filter((p) => p.verdict === 'VERIFIED').length, bugs: buggy.filter((p) => p.verdict === 'POSSIBLE APP BUG').length, of: buggy.length, flaky: r.proofs.filter((p) => p.verdict === 'FLAKY').length },
    errors: r.cases.filter((c) => c.error), unseen: r.sweep.filter((x) => x.error), again: r.cases.filter((c) => c.second_try && !c.error),
  };
}

const cell = (s: string) => s.replaceAll('|', '\\|').replace(/\s+/g, ' ').slice(0, 220);
export function markdown(r: Results, meta: Meta): string {
  const s = score(r), n = s.found.filter((f) => f.state === 'found').length, yes = s.alarms.filter((a) => a.sure === 'yes').length;
  const lines = [
    '| | Result |', '| --- | --- |', `| Planted bugs found | **${n} of ${BUGS.length}** |`, `| False alarms | **${s.alarms.length}** (${yes} that Vortex called certain, ${s.alarms.length - yes} marked "maybe") |`, `| Flaky tests | **${s.tests.flaky}** of ${r.proofs.length} verifications |`,
    `| Tests written by Vortex | ${s.tests.verified} of ${s.tests.written} VERIFIED on the original shop, ${s.tests.bugs} of ${s.tests.of} said POSSIBLE APP BUG on the shop with the bugs |`, `| Time | ${meta.seconds} seconds for both builds, ${r.actions} actions, ${r.approvals.length} approvals |`,
    `| Real faults of the demo shop found on the way | ${s.real.length}${s.real.length ? `: ${s.real.map((k) => k.what).join('; ')}` : ''} |`, `| Where | ${meta.date}, ${meta.where}, Vortex ${meta.vortex} |`,
    '', '| Bug | What was wrong | Result | What Vortex showed |', '| --- | --- | --- | --- |', ...s.found.map((f) => `| ${f.bug.id} | ${cell(f.bug.what)} | ${f.state} | ${cell(f.finding ?? '')} |`),
    '', '| Test | Build | Verdict | Runs | Seconds | Reason |', '| --- | --- | --- | --- | --- | --- |', ...r.proofs.map((p) => `| ${p.name} | ${p.build === 'clean' ? 'original' : 'with bugs'} | ${p.verdict} | ${p.runs} | ${p.seconds} | ${cell(p.reasons.join(' '))} |`),
  ];
  if (s.alarms.length) lines.push('', '| False alarm on | How sure | What Vortex said |', '| --- | --- | --- |', ...s.alarms.map((a) => `| ${a.where} | ${a.sure} | ${cell(a.what)} |`));
  if (s.errors.length) lines.push('', 'Cases that did not run to the end:', '', ...s.errors.map((e) => `- ${e.id} (${e.build}): ${cell(e.error!)}`));
  if (s.unseen.length) lines.push('', 'Pages that could not be looked at:', '', ...s.unseen.map((e) => `- ${e.page}: ${cell(e.error!)}`));
  if (s.again.length) lines.push('', 'Cases that stopped and needed a second try:', '', ...s.again.map((e) => `- ${e.id} (${e.build}): ${cell(e.second_try!)}`));
  return lines.join('\n') + '\n';
}
