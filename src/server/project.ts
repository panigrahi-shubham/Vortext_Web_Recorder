// What the panel's Tests and Results windows show: saved tests with their last result, and earlier runs.
// Everything is read from files that saving and running already write.
import fs from 'node:fs';
import path from 'node:path';
import { listRuns, runDirectory, type RunRecord } from '../framework/history';
import { discoverModules } from '../framework/modules';
import { listRecordings, type SavedRecording } from '../framework/saving';
import type { Why } from '../framework/why';

export interface LastResult { id: string; passed: boolean; at: string; ms: number | null; /** the test was saved again after this run */ old: boolean }
export interface ProjectTest extends SavedRecording { module: string; file: string; last: LastResult | null }
export interface ProjectRun { id: string; status: RunRecord['status']; at: string; ms: number | null; what: string; reason: string | null }

const posix = (p: string) => p.split(path.sep).join('/');
const ms = (r: RunRecord) => (r.finishedAt ? Date.parse(r.finishedAt) - Date.parse(r.startedAt) : null);

export function readWhy(root: string, id: string): Why[] {
  try { return JSON.parse(fs.readFileSync(path.join(runDirectory(root, id), 'why.json'), 'utf8')) as Why[]; } catch { return []; }
}

/** What a run did, in words: the test, the module, or everything. */
function describeRun(root: string, run: RunRecord, titles: Map<string, string>): string {
  const { file, module, title } = run.selection;
  const name = file ? titles.get(posix(path.relative(root, path.resolve(root, file)))) ?? path.basename(file).replace(/\.spec\.ts$/, '') : module ? `All tests of ${module}` : 'All tests';
  return title ? `${name}: ${title}` : name;
}

/** Passed or failed for one test, or null when this run does not say. */
function resultFor(root: string, run: RunRecord, test: { module: string; file: string }): boolean | null {
  const { file, module, title } = run.selection;
  if (title || (run.status !== 'passed' && run.status !== 'failed')) return null;
  if (file) return posix(path.relative(root, path.resolve(root, file))) === test.file ? run.status === 'passed' : null;
  if (module && module !== test.module) return null;
  if (run.status === 'passed') return true;
  const why = readWhy(root, run.id);
  if (!why.length) return null; // it failed, but not known where
  return !why.some((w) => w.file === test.file);
}

export function projectOverview(root: string, limit = 100): { modules: string[]; tests: ProjectTest[]; runs: ProjectRun[] } {
  const modules = discoverModules(root);
  const runs = listRuns(root);
  const tests = modules.flatMap((module) => listRecordings(root, module).map((r): ProjectTest => {
    const file = posix(path.join('tests', module, r.name, 'specs', `${r.name}.spec.ts`));
    let last: LastResult | null = null;
    for (const run of runs) {
      const passed = resultFor(root, run, { module, file });
      if (passed === null) continue;
      last = { id: run.id, passed, at: run.startedAt, ms: run.selection.file ? ms(run) : null, old: Date.parse(run.startedAt) < Date.parse(r.savedAt) };
      break;
    }
    return { ...r, module, file, last };
  }));
  const titles = new Map(tests.map((t) => [t.file, t.title]));
  return {
    modules, tests,
    runs: runs.slice(0, limit).map((run) => {
      const why = run.status === 'failed' ? readWhy(root, run.id) : [];
      return { id: run.id, status: run.status, at: run.startedAt, ms: ms(run), what: describeRun(root, run, titles), reason: why.length ? why[0].title + (why.length > 1 ? ` (and ${why.length - 1} more)` : '') : null };
    }),
  };
}

export function runDetail(root: string, id: string): { run: RunRecord; why: Why[]; output: string } {
  const run = listRuns(root).find((r) => r.id === id);
  if (!run) throw new Error('This run is no longer there. Press Refresh.');
  let output = '';
  try { output = fs.readFileSync(path.join(runDirectory(root, id), 'output.log'), 'utf8').slice(-40000); } catch { /* still running, or stopped early */ }
  return { run, why: readWhy(root, id), output };
}

/** A picture or video of a failure, only when the run names it and it lies inside the reports. */
export function runEvidence(root: string, id: string, test: number, kind: 'screenshot' | 'video'): string | null {
  const named = readWhy(root, id)[test]?.[kind];
  if (!named) return null;
  const file = path.resolve(root, named), reports = path.join(root, 'reports') + path.sep;
  return file.startsWith(reports) && file.endsWith(kind === 'video' ? '.webm' : '.png') && fs.existsSync(file) ? file : null;
}
