// Finds and runs a command-line tool without a shell, on Windows, macOS and Linux.
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ProviderError } from './types';

export interface Command {
  file: string;
  args: string[]; // always passed first, such as the script behind a .cmd launcher
}

const isFile = (f: string) => fs.statSync(f, { throwIfNoEntry: false })?.isFile() === true;

/**
 * The program behind an npm launcher (`claude.cmd`). Node cannot start a .cmd file without a shell, and a
 * shell would interpret special characters, so the launcher is read and never run. null = not an npm launcher.
 */
export function readCmdLauncher(text: string, launcher: string): Command | null {
  const line = text.split(/\r?\n/).reverse().find((l) => l.includes('%*'));
  const target = line && /"%(?:~dp0|dp0%)\\?([^"%]+)"\s+%\*/i.exec(line)?.[1];
  if (!target) return null;
  const file = path.join(path.dirname(launcher), ...target.split(/[\\/]+/));
  if (!isFile(file)) return null;
  if (/\.exe$/i.test(file)) return { file, args: [] };
  if (/\.[cm]?js$/i.test(file) || !path.extname(file)) return { file: process.execPath, args: [file] };
  return null;
}

/** Look a tool up in PATH. Relative PATH entries are ignored: they could point into the project. */
export function findCommand(name: string, env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform): Command | null {
  const value = env.PATH ?? Object.entries(env).find(([k]) => k.toUpperCase() === 'PATH')?.[1] ?? '';
  for (const entry of value.split(platform === 'win32' ? ';' : ':')) {
    const dir = entry.replace(/^"(.*)"$/, '$1');
    if (!path.isAbsolute(dir)) continue;
    if (platform !== 'win32') {
      const file = path.join(dir, name);
      try {
        fs.accessSync(file, fs.constants.X_OK);
        if (isFile(file)) return { file, args: [] };
      } catch {
        /* not here */
      }
      continue;
    }
    if (isFile(path.join(dir, `${name}.exe`))) return { file: path.join(dir, `${name}.exe`), args: [] };
    const launcher = path.join(dir, `${name}.cmd`);
    if (isFile(launcher)) {
      const found = readCmdLauncher(fs.readFileSync(launcher, 'utf8'), launcher);
      if (found) return found;
    }
  }
  return null;
}

/** The tool's own login may live in the environment. Keys and test secrets of other tools do not belong there. */
export function toolEnv(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  return Object.fromEntries(Object.entries(env).filter(([k]) => !/^(?:GROQ|GEMINI|AI|TEST|VORTEX)_/i.test(k)));
}

const running = new Set<ChildProcess>();
/** Stop a tool and everything it started. */
function killTree(child: ChildProcess): void {
  if (child.pid === undefined || child.exitCode !== null || child.signalCode !== null) return;
  if (process.platform === 'win32') {
    const taskkill = path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'taskkill.exe');
    spawnSync(taskkill, ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore', timeout: 5000 });
  } else {
    try {
      process.kill(-child.pid, 'SIGKILL'); // the tool leads its own process group
    } catch {
      /* already gone */
    }
  }
  child.kill('SIGKILL');
}
let watchingExit = false;

export interface RunResult {
  code: number | null;
  stdout: string;
  stderr: string;
}

export interface RunOptions {
  cwd: string;
  env: NodeJS.ProcessEnv;
  input?: string;
  signal?: AbortSignal;
  maxOutput?: number;
}

export function runCommand(command: Command, args: string[], o: RunOptions): Promise<RunResult> {
  return new Promise((resolve, reject) => {
    if (o.signal?.aborted) return reject(new ProviderError('cancelled', 'was cancelled'));
    if (!watchingExit) {
      watchingExit = true;
      process.once('exit', () => running.forEach(killTree));
    }
    const child = spawn(command.file, [...command.args, ...args], {
      cwd: o.cwd,
      env: o.env,
      shell: false,
      windowsHide: true,
      detached: process.platform !== 'win32',
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    running.add(child);
    const out: Buffer[] = [];
    const err: Buffer[] = [];
    let size = 0;
    let problem: ProviderError | null = null;
    const stop = (error: ProviderError) => {
      problem ??= error;
      killTree(child);
    };
    const onAbort = () => stop(o.signal!.reason instanceof ProviderError ? o.signal!.reason : new ProviderError('cancelled', 'was cancelled'));
    o.signal?.addEventListener('abort', onAbort, { once: true });
    const collect = (into: Buffer[]) => (chunk: Buffer) => {
      size += chunk.length;
      if (size > (o.maxOutput ?? 1_000_000)) stop(new ProviderError('bad_output', 'printed too much'));
      else into.push(chunk);
    };
    child.stdout.on('data', collect(out));
    child.stderr.on('data', collect(err));
    child.stdin.on('error', () => {}); // the tool may exit before it reads everything
    child.stdin.end(o.input ?? '');
    const finish = (settle: () => void) => {
      running.delete(child);
      o.signal?.removeEventListener('abort', onAbort);
      settle();
    };
    child.once('error', () => finish(() => reject(problem ?? new ProviderError('failed', 'could not be started'))));
    child.once('close', (code) => finish(() => (problem ? reject(problem) : resolve({ code, stdout: Buffer.concat(out).toString('utf8'), stderr: Buffer.concat(err).toString('utf8') }))));
  });
}

/** Run a job in a new, empty folder, and remove the folder afterwards. */
export async function inEmptyFolder<R>(job: (dir: string) => Promise<R>): Promise<R> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vortex-ai-'));
  try {
    return await job(dir);
  } finally {
    try {
      fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
    } catch {
      /* Windows can keep a stopped program's folder locked for a moment; it is in the temp folder */
    }
  }
}
