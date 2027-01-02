// The demo shop benchmark: the same cases on the original shop and on one with 20 planted faults, through the tools of
// the MCP server. npm run bench [-- --results <folder>] [-- --only case,case] [-- --no-tests]
// Everything is local. Four processes share the work; each has its own shop, browser and project.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { createAgent } from '../../src/agent';
import { startFixtureServer } from '../../src/fixtures/server';
import { VERSION } from '../../src/util/version';
import { emptyProject } from '../../test/support/project';
import { plant } from './bugs';
import { CASES, PROOFS, RULES, SWEEP } from './cases';
import { markdown, type Build, type Results } from './report';
import { Tester } from './tester';

const option = (name: string) => { const i = process.argv.indexOf(name); return i < 0 ? undefined : process.argv[i + 1]; };
const results = path.resolve(option('--results') ?? 'reports/benchmark'), only = option('--only')?.split(','), part = option('--part'), PARTS = process.argv.includes('--no-tests') || only ? ['0/2', '1/2'] : ['0/2', '1/2', 'tests0/2', 'tests1/2'];
const seconds = (t: number) => Math.round((Date.now() - t) / 100) / 10;

async function work(name: string): Promise<void> {
  const [, tests, index, count] = /^(tests)?(\d)\/(\d)$/.exec(name)!, mine = <T>(list: readonly T[]) => list.filter((_, i) => i % Number(count) === Number(index)), label = name.replace('/', '-');
  const r: Results = { cases: [], proofs: [], sweep: [], reported: [], approvals: [], actions: 0 }, folder = path.join(results, label);
  fs.mkdirSync(folder, { recursive: true });
  process.env.TEST_SHOP_PASSWORD = 'secret_sauce';
  const shops = { clean: await startFixtureServer(), buggy: await startFixtureServer(0, plant) }, agent = createAgent({ root: emptyProject(`bench-${label}`), headless: true, client: () => 'Benchmark' });

  // ---- the person: allows what the cases need, and refuses everything else
  const EXPECTED = [/^Remember the business rule: /, /^Verify the test /, /^Click "Place order"/, /^Click "Remove"/];
  let over = false, n = 0;
  const person = (async () => {
    while (!over) {
      const w = agent.window.page(), what = w && !w.isClosed() ? await w.locator('.ask .what').first().textContent({ timeout: 100 }).catch(() => null) : null;
      if (w && what) { const allow = EXPECTED.some((e) => e.test(what)); r.approvals.push(`${allow ? 'allowed' : 'refused'}: ${what}`); if (!allow) console.log(`the person refused: ${what}`); await w.getByRole('button', { name: allow ? 'Allow once' : 'Refuse' }).first().click({ timeout: 2000 }).catch(() => {}); }
      await new Promise((done) => setTimeout(done, 100));
    }
  })();
  let now = '';
  const tester = (build: Build) => new Tester(agent, shops[build].url, (tool, a) => { const base = path.join(folder, `${String(++n).padStart(4, '0')}-${build}-${now}-${tool}`); fs.writeFileSync(`${base}.txt`, a.text); a.pictures.forEach((p, i) => fs.writeFileSync(`${base}-${i + 1}.png`, p)); });
  const rules: Record<string, string> = {};
  try {
    for (const build of ['clean', 'buggy'] as const) {
      const t = tester(build), other = shops.clean.url;
      if (!tests) for (const c of mine(CASES.filter((x) => !only || only.includes(x.id)))) {
        const t0 = Date.now();
        let findings: string[] = [], error: string | null = null, again: string | null = null;
        now = c.id;
        for (let turn = 0; turn < 2; turn++) {
          try { await t.open(c.device ?? 'desktop', c.page); findings = await c.run(t, build, other); error = null; break; } catch (e) { error = (e as Error).message.slice(0, 500); again ??= error; }
        }
        r.cases.push({ id: c.id, build, findings, error, second_try: again, seconds: seconds(t0) });
        console.log(`${build === 'clean' ? 'original ' : 'with bugs'}  ${error ? 'STOP ' : findings.length ? 'WRONG' : 'ok   '}  ${c.id} (${seconds(t0)} s)${error ? `: ${error}` : findings.map((f) => `\n        ${f}`).join('')}`);
      }
      if (!tests && build === 'clean' && !only) for (const [page, device] of mine(SWEEP.flatMap((p) => (['desktop', 'tablet', 'phone'] as const).map((d) => [p, d] as const)))) {
        now = `look-${device}`;
        try { await t.open(device, page); const findings = await t.check(); r.sweep.push({ page: `${page} (${device})`, findings }); if (findings.length) console.log(`look at ${page} (${device}):${findings.map((f) => `\n        ${f}`).join('')}`); } catch (e) { r.sweep.push({ page: `${page} (${device})`, findings: [], error: (e as Error).message.slice(0, 300) }); }
      }
      if (tests) for (const p of mine(PROOFS)) {
        const t0 = Date.now(), test = `bench/${p.name.replaceAll(' ', '-')}`;
        let verdict = 'COULD NOT RUN', reasons: string[] = [], runs = 0;
        now = p.name.replaceAll(' ', '-');
        try {
          // The test holds the address of the shop, so the faults come to the same address.
          shops.clean.setMutation(build === 'clean' ? 'none' : plant);
          if (build === 'clean') {
            await tester('clean').open('desktop', '/inventory.html');
            rules[p.rule] ??= (await t.tool('remember', { what: 'business_rule', text: RULES[p.rule] })).own.remembered;
            await t.tool('generate_test', { name: p.name, module: 'bench', steps: p.steps, checks: [{ ...p.check, expected_from: 'business_rules', rule: rules[p.rule] }] });
          }
          let a = await t.tool('verify_test', { test });
          while (a.own.finished === false) a = await t.tool('get_job', { job_id: a.own.job_id, wait_seconds: 45 });
          verdict = a.own.verdict; reasons = a.data.reasons ?? []; runs = (a.data.runs ?? []).length;
        } catch (e) { reasons = [(e as Error).message.slice(0, 500)]; }
        r.proofs.push({ name: p.name, build, bug: p.bug, verdict, reasons, runs, seconds: Math.round(seconds(t0)) });
        console.log(`${build === 'clean' ? 'original ' : 'with bugs'}  test "${p.name}": ${verdict} (${seconds(t0)} s) ${reasons.join(' ')}`);
      }
      r.reported.push(...t.reported.map((what) => ({ build, what })));
      r.actions += t.actions;
    }
  } finally { over = true; await person; await agent.close(); await shops.clean.close(); await shops.buggy.close(); }
  fs.writeFileSync(path.join(results, `${label}.json`), JSON.stringify(r, null, 1));
}

async function main(): Promise<void> {
  if (part) return work(part);
  const began = Date.now();
  fs.mkdirSync(results, { recursive: true });
  for (const p of PARTS) fs.rmSync(path.join(results, `${p.replace('/', '-')}.json`), { force: true });
  const codes = await Promise.all(PARTS.map((p) => new Promise<number>((done) => spawn(process.execPath, ['--import', 'tsx', __filename, '--part', p, '--results', results, ...(only ? ['--only', only.join()] : [])], { stdio: 'inherit' }).on('exit', (c) => done(c ?? 1)))));
  const parts = PARTS.flatMap((p) => { try { return [JSON.parse(fs.readFileSync(path.join(results, `${p.replace('/', '-')}.json`), 'utf8')) as Results]; } catch { return []; } });
  const all = { cases: parts.flatMap((x) => x.cases), proofs: parts.flatMap((x) => x.proofs), sweep: parts.flatMap((x) => x.sweep), reported: parts.flatMap((x) => x.reported), approvals: parts.flatMap((x) => x.approvals), actions: parts.reduce((a, x) => a + x.actions, 0) };
  const text = markdown(all, { date: new Date().toISOString().slice(0, 10), where: 'Chromium on this computer', vortex: VERSION, seconds: Math.round(seconds(began)) });
  fs.writeFileSync(path.join(results, 'results.json'), JSON.stringify(all, null, 1));
  fs.writeFileSync(path.join(results, 'report.md'), text);
  console.log(`\n${text}`);
  if (codes.some((c) => c)) process.exitCode = 1;
}
void main();
