import fs from 'node:fs';
import path from 'node:path';
import { generate } from '../codegen';
import { slug } from '../codegen/naming';
import { contentHash, loadRecording, recordingFile, type RecordingFile } from '../commands/recording';
import { saveFiles, type SaveEntry } from '../codegen/save';
import type { GenerateOptions, GeneratedFile, Step } from '../types';
import { readTextFile } from '../util/files';
import { discoverModules, moduleDirectory } from './modules';
import { validateGenerated } from './validate';

export function recordingDestination(root: string, module: string, name: string): string {
  const base = moduleDirectory(root, module);
  if (!name.trim() || name.trim() === 'recorded flow') throw new Error('Enter a test case name before saving.');
  const flow = slug(name);
  if (!flow || flow === '.' || flow === '..') throw new Error('Enter a meaningful test case name.');
  return path.join(base, flow);
}

export function frameworkPreview(root: string, module: string, steps: Step[], options: GenerateOptions) {
  const directory = recordingDestination(root, module, options.flowName);
  const gen = { ...options, outDirFromCwd: path.relative(root, directory).replace(/\\/g, '/') };
  return { directory, options: gen, files: generate(steps, gen).files };
}

export function saveRecording(root: string, module: string, steps: Step[], options: GenerateOptions, editedFiles?: GeneratedFile[]): { file: string; entries: SaveEntry[] } {
  if (steps.length < 2) throw new Error('Record an action or assertion before saving a test.');
  const preview = frameworkPreview(root, module, steps, options);
  const generated = editedFiles ?? preview.files;
  if (generated.some(f => !preview.files.some(p => p.path === f.path))) throw new Error('Code edits must target an existing generated file.');
  const files = [...generated, recordingFile(steps, preview.options, preview.files)];
  validateGenerated(generated, preview.directory);
  // Each recording owns its Page Objects and fixtures. Never overwrite another flow.
  if (fs.existsSync(preview.directory)) throw new Error('A recording with this name already exists in this module. Choose a new test name, or open the saved test to change it.');
  fs.mkdirSync(preview.directory); // exclusive creation also prevents two panels racing
  const entries = saveFiles(files, preview.directory, { cwd: root });
  return { file: path.join(preview.directory, 'specs', `${slug(options.flowName)}.spec.ts`), entries };
}

export interface SavedRecording {
  name: string; // folder name inside the module
  title: string;
  steps: number;
  savedAt: string;
}

const recordingPath = (directory: string) => path.join(directory, 'recordings', `${path.basename(directory)}.recording.json`);

/** Saved tests of a module that can be reopened, by name. */
export function listRecordings(root: string, module: string): SavedRecording[] {
  const base = moduleDirectory(root, module);
  const out: SavedRecording[] = [];
  for (const entry of fs.readdirSync(base, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const file = recordingPath(path.join(base, entry.name));
    if (!fs.existsSync(file)) continue;
    try {
      const rec = loadRecording(file);
      out.push({ name: entry.name, title: rec.options.flowName, steps: rec.steps.length, savedAt: rec.savedAt });
    } catch { /* not a readable recording: it cannot be reopened */ }
  }
  return out.sort((a, b) => a.name.localeCompare(b.name));
}

/**
 * Saved tests to learn the next step from, newest first: those of the same site, and all of the
 * chosen module (the same product is often recorded on localhost, staging and production).
 */
export function savedFlows(root: string, module: string, host: string, limit = 200): { name: string; steps: Step[] }[] {
  const files: { file: string; module: string; at: number }[] = [];
  for (const m of discoverModules(root)) {
    const base = moduleDirectory(root, m);
    for (const entry of fs.readdirSync(base, { withFileTypes: true })) {
      const file = recordingPath(path.join(base, entry.name));
      const stat = entry.isDirectory() ? fs.statSync(file, { throwIfNoEntry: false }) : undefined;
      if (stat) files.push({ file, module: m, at: stat.mtimeMs });
    }
  }
  return readFlows(files, (f) => f.module === module, host, limit);
}

/** The same for recordings kept in one folder (the recorder without a framework project). */
export function flowsInFolder(directory: string, host: string, limit = 200): { name: string; steps: Step[] }[] {
  if (!fs.existsSync(directory)) return [];
  const files = fs.readdirSync(directory).filter((f) => f.endsWith('.recording.json')).map((f) => path.join(directory, f));
  return readFlows(files.map((file) => ({ file, at: fs.statSync(file).mtimeMs })), () => false, host, limit);
}

function readFlows<T extends { file: string; at: number }>(files: T[], always: (f: T) => boolean, host: string, limit: number) {
  const out: { name: string; steps: Step[] }[] = [];
  for (const f of files.sort((a, b) => b.at - a.at)) {
    if (out.length >= limit) break;
    try {
      const rec = loadRecording(f.file);
      if (always(f) || hostOf(rec.steps[0]?.page.url) === host) out.push({ name: rec.options.flowName, steps: rec.steps });
    } catch { /* not a readable recording: nothing to learn from it */ }
  }
  return out;
}

export function hostOf(url: string | undefined): string | null {
  try { return new URL(url ?? '').host; } catch { return null; }
}

export interface OpenedRecording {
  module: string;
  name: string;
  directory: string;
  file: string; // the spec
  recording: RecordingFile;
  editedFiles: string[]; // changed by hand since the last save
}

export function openRecording(root: string, module: string, name: string): OpenedRecording {
  if (!listRecordings(root, module).some((r) => r.name === name)) throw new Error(`No saved recording named "${name}" in ${module}.`);
  const directory = path.join(moduleDirectory(root, module), name);
  const recording = loadRecording(recordingPath(directory));
  const edited = [...generatedFiles(recording)].filter(([file, hash]) => isEdited(directory, file, hash)).map(([file]) => file);
  return { module, name, directory, file: path.join(directory, 'specs', `${name}.spec.ts`), recording, editedFiles: edited };
}

/** Files the last save generated, with the hash they had. Paths come from a file on disk, so only known shapes count. */
function generatedFiles(recording: RecordingFile): Map<string, string> {
  // recordings saved before hashes existed: generate again and compare with that
  const files = recording.files ?? Object.fromEntries(generate(recording.steps, recording.options).files.map((f) => [f.path, contentHash(f.content)]));
  return new Map(Object.entries(files).filter(([file]) => /^(?:specs|pages|fixtures|utils)\/[\w.-]+$/.test(file)));
}

function isEdited(directory: string, file: string, hash: string): boolean {
  const full = path.join(directory, file);
  return fs.existsSync(full) && contentHash(readTextFile(full)) !== hash;
}

/** Saving would replace changes the user made outside the recorder. */
export class EditedFilesError extends Error {
  constructor(readonly files: string[]) {
    super(`Saving would replace files that were edited by hand: ${files.join(', ')}`);
  }
}

/**
 * Save a reopened test under its own name. The previous version is copied to
 * .tmp/recording-backups first, and hand-edited files are replaced only with `replaceEdited`.
 */
export function updateRecording(
  root: string,
  opened: { module: string; name: string; savedAt: string },
  steps: Step[],
  options: GenerateOptions,
  opts: { editedFiles?: GeneratedFile[]; replaceEdited?: boolean } = {},
): { file: string; entries: SaveEntry[]; savedAt: string; backup: string } {
  if (steps.length < 2) throw new Error('Record an action or assertion before saving a test.');
  const current = openRecording(root, opened.module, opened.name);
  if (current.recording.savedAt !== opened.savedAt) throw new Error('This test was saved somewhere else after you opened it. Open it again, or save with a new name.');
  const preview = frameworkPreview(root, opened.module, steps, options);
  if (preview.directory !== current.directory) throw new Error('The test name changed. Save it as a new test instead.');
  const generated = opts.editedFiles ?? preview.files;
  if (generated.some((f) => !preview.files.some((p) => p.path === f.path))) throw new Error('Code edits must target an existing generated file.');
  validateGenerated(generated, preview.directory);

  const next = new Map(generated.map((f) => [f.path, f.content]));
  const lost = [...next].filter(([file, content]) => {
    if (file.startsWith('assets/')) return false; // saveFiles keeps the user's real files
    const full = path.join(current.directory, file);
    if (!fs.existsSync(full) || contentHash(readTextFile(full)) === contentHash(content)) return false;
    return current.editedFiles.includes(file) || !generatedFiles(current.recording).has(file);
  }).map(([file]) => file);
  const obsolete = [...generatedFiles(current.recording).keys()].filter((file) => !next.has(file) && fs.existsSync(path.join(current.directory, file)));
  lost.push(...obsolete.filter((file) => current.editedFiles.includes(file)));
  if (lost.length && !opts.replaceEdited) throw new EditedFilesError(lost);

  const backup = path.join(root, '.tmp', 'recording-backups', opened.module, opened.name, new Date().toISOString().replace(/[:.]/g, '-'));
  fs.cpSync(current.directory, backup, { recursive: true });
  const recording = recordingFile(steps, preview.options, preview.files);
  try {
    const entries = saveFiles([...generated, recording], current.directory, { cwd: root, overwrite: true });
    for (const file of obsolete) fs.rmSync(path.join(current.directory, file));
    return { file: current.file, entries, savedAt: (JSON.parse(recording.content) as RecordingFile).savedAt, backup };
  } catch (e) {
    fs.cpSync(backup, current.directory, { recursive: true, force: true });
    throw e;
  }
}
