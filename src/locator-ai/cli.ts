// Shared by the command-line providers: find the tool, read its --help, check the sign-in.
import { findCommand, inEmptyFolder, runCommand, toolEnv, type Command, type RunResult } from './process';
import { ProviderError, type Availability } from './types';

export class CliTool {
  readonly env: NodeJS.ProcessEnv;
  private readonly name: string;
  private readonly label: string;
  private readonly find: () => Command | null;
  private command: Command | null = null;
  help = '';

  constructor(name: string, label: string, env: NodeJS.ProcessEnv, find?: () => Command | null) {
    this.name = name;
    this.label = label;
    this.env = toolEnv(env);
    this.find = find ?? (() => findCommand(name, env));
  }

  /**
   * Flags differ between versions, so the installed version is asked. A tool that lacks a safety flag is
   * not used at all: running it with fewer limits is never the fallback.
   */
  async check(helpArgs: string[], required: string[], loginArgs: string[], signal?: AbortSignal): Promise<Availability> {
    this.command = this.find();
    if (!this.command) return { ok: false, reason: `${this.label} is not installed (no "${this.name}" command found)` };
    return inEmptyFolder(async (cwd) => {
      const help = await this.run(helpArgs, { cwd, signal });
      this.help = help.stdout + help.stderr;
      const missing = required.filter((flag) => !this.has(flag));
      if (help.code !== 0 || missing.length) return { ok: false, reason: `this version of ${this.label} does not work with Vortex${missing.length ? ` (it has no ${missing.join(', ')})` : ''}. Try updating it` };
      const login = await this.run(loginArgs, { cwd, signal });
      return login.code === 0 ? { ok: true } : { ok: false, reason: `${this.label} is not signed in. Run "${this.name}" once and sign in` };
    });
  }

  has(flag: string): boolean {
    return new RegExp(`(?:^|[\\s,])${flag}(?![\\w-])`, 'm').test(this.help);
  }

  run(args: string[], o: { cwd: string; signal?: AbortSignal; input?: string }): Promise<RunResult> {
    if (!this.command) throw new ProviderError('failed', 'was not checked first');
    return runCommand(this.command, args, { ...o, env: this.env });
  }

  /** What went wrong, in our words: the tool's own output can hold private data and is not shown. */
  problem(result: RunResult): ProviderError {
    const text = result.stdout + result.stderr;
    if (/\b429\b|rate.?limit|usage limit|too many requests|quota|limit reached/i.test(text)) return new ProviderError('rate_limit', 'has reached its usage limit. Try again later');
    if (/\b401\b|not logged in|log ?in|sign in|unauthori[sz]ed|authenticat/i.test(text)) return new ProviderError('failed', `is not signed in. Run "${this.name}" once and sign in`);
    return new ProviderError('failed', `stopped with an error (code ${result.code})`);
  }
}
