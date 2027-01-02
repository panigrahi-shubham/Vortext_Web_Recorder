#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { parseArgs, str, bool, parseViewport } from '../util/args';
import { discoverModules, moduleDirectory } from './modules';
import { runTests } from './runner';
import { checkReadiness } from './doctor';
import { spawn } from 'node:child_process';
import { openRecording } from './saving';
import { listRuns, reportDirectory } from './history';
import { VERSION } from '../util/version';

async function main() {
  const root = process.cwd();
  const args = parseArgs(process.argv.slice(2));
  if (bool(args, 'version')) { console.log(VERSION); return; }
  const cmd = args._[0];
  if (cmd === 'history') {
    const runs = listRuns(root);
    if (bool(args, 'json')) console.log(JSON.stringify(runs, null, 2));
    else if (!runs.length) console.log('No recorded runs yet. Execute tests with vortex-qa run.');
    else for (const run of runs) console.log(`${run.id}  ${run.status}  ${run.selection.module ?? run.selection.file ?? 'all tests'}${run.htmlReport ? '  [HTML report]' : ''}`);
    return;
  }
  if (cmd === 'report') {
    const id = str(args, 'run');
    if (!id) throw new Error('Usage: vortex-qa report --run <run-id>');
    const directory = reportDirectory(root, id);
    if (bool(args, 'path')) { console.log(directory); return; }
    const child = spawn(process.execPath, [require.resolve('@playwright/test/cli'), 'show-report', directory, '--host', '127.0.0.1'], { stdio: 'inherit' });
    child.once('error', error => { console.error(error.message); process.exitCode = 1; });
    child.once('exit', code => { process.exitCode = code ?? 1; });
    return;
  }
  if (cmd === 'init') {
    const { initProject } = await import('./init');
    const written = initProject(root);
    console.log(written.length ? `Created: ${written.join(', ')}` : 'Existing configuration preserved.');
    console.log('Module ready: tests/my-product. Record with vortex-qa record --url <url> --module my-product');
    return;
  }
  if (cmd === 'scout') {
    const url = str(args, 'url');
    const selector = str(args, 'selector');
    if (!url || !selector) throw new Error('Usage: vortex-qa scout --url <url> --selector <unique-css-selector>');
    const { runScout } = await import('../commands/scout');
    console.log(JSON.stringify(await runScout(url, selector), null, 2));
    return;
  }
  if (cmd === 'doctor') {
    const checks = await checkReadiness({ out: path.join(root, 'tests'), url: str(args, 'url'), panelPort: Number(str(args, 'panel-port', '4800')), storageState: str(args, 'storage-state'), launchBrowser: true });
    for (const check of checks) console.log(`${check.ok ? 'PASS' : 'FAIL'} ${check.name}: ${check.message}`);
    if (checks.some(check => !check.ok)) process.exitCode = 1;
    return;
  }
  if (cmd === 'modules') { console.log(discoverModules(root).join('\n')); return; }
  if (cmd === 'run') {
    const result = await runTests(root, { module: str(args, 'module'), file: str(args, 'file'), title: str(args, 'title'), list: bool(args, 'list'), headed: bool(args, 'headed'), video: bool(args, 'video') }, s => process.stdout.write(s));
    // Execution streams its output; discovery and list results are returned.
    if (bool(args, 'list') || !result.output.includes('Running ')) console.log(result.output);
    (result.why ?? []).forEach((w, i) => console.log(`\nWhy it failed${w.test ? `: ${w.test}` : ''}\n  ${w.title}.${w.symptom ? ` After that: ${w.symptom}.` : ''}${w.step ? `\n  Step ${w.step}` : ''}\n  ${w.hint}\n  Bug report: ${path.join('reports', 'history', result.runId!, `bug-report-${i + 1}.txt`)}`));
    if (result.runId) console.log(`\nRun saved: ${result.runId}\nView runs: vortex-qa history`);
    process.exitCode = result.code;
    return;
  }
  if (cmd === 'mcp') {
    const { runMcp } = await import('../mcp/server');
    await runMcp({ root: path.resolve(str(args, 'project') ?? root), headless: bool(args, 'headless'), url: str(args, 'url'), storageState: str(args, 'storage-state'), testIdAttr: str(args, 'test-id-attr') });
    return;
  }
  if (cmd === 'record') {
    if (str(args, 'out')) throw new Error('Framework recordings use a selected module. Use --module, or use npm run record:legacy for the original --out option.');
    const practice = bool(args, 'practice'); // the demo shop of this package, in its own module
    const module = str(args, 'module') ?? (practice ? 'practice' : undefined);
    if (practice) { fs.mkdirSync(path.join(root, 'tests', module!), { recursive: true }); }
    if (module) moduleDirectory(root, module);
    const open = str(args, 'open');
    if (args.open !== undefined && (!open || !module)) throw new Error('Usage: vortex-qa record --module <module> --open <saved-test-name>');
    const saved = open ? openRecording(root, module!, open).recording : null;
    const { runRecord } = await import('../commands/record');
    // always the same port, so that saved practice tests run again later
    const shop = practice ? await (await import('../fixtures/server')).startFixtureServer(4900).catch(() => { throw new Error('The practice shop needs port 4900, and another program uses it. Is another practice recorder still open?'); }) : null;
    if (shop) console.log('\n  Practice shop: sign in with standard_user and secret_sauce. Saved practice tests run while this recorder is open.');
    await runRecord('record', {
      frameworkRoot: root, module, openSaved: open, url: shop ? shop.url + '/' : str(args, 'url') ?? saved?.steps[0]?.value, out: path.join(root, 'tests'), name: str(args, 'name'),
      viewport: saved?.options.viewport ?? parseViewport(str(args, 'viewport')), browser: 'chromium',
      panelPort: Number(str(args, 'panel-port', '4800')), style: str(args, 'style') === 'flat' ? 'flat' : 'pom',
      storageState: str(args, 'storage-state'), saveState: str(args, 'save-state'), baseURL: str(args, 'base-url') ?? process.env.BASE_URL,
      testIdAttr: str(args, 'test-id-attr') ?? process.env.TEST_ID_ATTRIBUTE, allowCss: bool(args, 'allow-css'), keepSecrets: false,
      overwrite: false, coordsRatio: bool(args, 'coords-ratio'), openPanel: !bool(args, 'no-panel-open'),
      headless: bool(args, 'headless'), screenshots: bool(args, 'screenshots'),
    }).finally(() => shop?.close());
    return;
  }
  console.log('Vortex QA v3\n  vortex-qa init\n  vortex-qa history [--json]\n  vortex-qa report --run <run-id> [--path]\n  vortex-qa scout --url <url> --selector <unique-css-selector>\n  npm run qa:doctor\n  npm run qa -- modules\n  npm run qa -- record --url https://your-app.example --module my-product\n  npm run qa -- record --module my-product --open saved-test-name\n  npm run practice        (records on the demo shop of this package)\n  vortex-qa mcp [--project folder] [--url <url>] [--storage-state file] [--headless]   (for Claude Code, Codex and Gemini CLI, see docs/MCP.md)\n  npm run qa -- run [--module name | --file tests/module/flow/specs/flow.spec.ts] [--title "case name"] [--list] [--headed] [--video]');
  if (cmd && cmd !== 'help') process.exitCode = 1;
}
main().catch(e => { console.error(e instanceof Error ? e.message : String(e)); process.exitCode = 1; });
