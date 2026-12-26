// Codex CLI, non-interactive (codex exec). Read-only sandbox, and its command and web tools are switched off.
import fs from 'node:fs';
import path from 'node:path';
import { CliTool } from './cli';
import { inEmptyFolder, type Command } from './process';
import { answerSchema, fullPrompt } from './prompt';
import { ProviderError, type Availability, type LocatorProvider, type SuggestContext } from './types';

/** Tools it does not need here. Only the ones the installed version knows are switched off by name. */
const TOOLS = ['shell_tool', 'unified_exec', 'apps', 'plugins', 'browser_use', 'browser_use_external', 'in_app_browser', 'computer_use', 'image_generation', 'multi_agent', 'view_image', 'tool_suggest', 'memories'];

export class CodexCliProvider implements LocatorProvider {
  readonly name = 'Codex';
  private readonly tool: CliTool;
  constructor(env: NodeJS.ProcessEnv, find?: () => Command | null) {
    this.tool = new CliTool('codex', 'Codex CLI', env, find);
  }

  isAvailable(signal?: AbortSignal): Promise<Availability> {
    return this.tool.check(['exec', '--help'], ['--sandbox', '--ephemeral', '--skip-git-repo-check', '--ignore-user-config', '--output-schema', '--output-last-message', '--disable'], ['login', 'status'], signal);
  }

  async suggest(context: SuggestContext, signal: AbortSignal): Promise<string> {
    // two folders: the tool works in the empty one, and the answer goes to the other one
    return inEmptyFolder((cwd) =>
      inEmptyFolder(async (files) => {
        const known = await this.tool.run(['features', 'list'], { cwd, signal });
        const names = new Set(known.stdout.split(/\r?\n/).map((l) => l.trim().split(/\s+/)[0]));
        if (known.code !== 0 || !names.has('shell_tool')) throw new ProviderError('failed', 'was not used, because this version cannot switch off its command tool');
        const schema = path.join(files, 'schema.json');
        const answer = path.join(files, 'answer.json');
        fs.writeFileSync(schema, JSON.stringify(answerSchema(context.strategies)));
        const args = ['exec', '--sandbox', 'read-only', '--ephemeral', '--skip-git-repo-check', '--ignore-user-config', '--output-schema', schema, '--output-last-message', answer];
        if (this.tool.has('--ignore-rules')) args.push('--ignore-rules');
        if (this.tool.has('--color')) args.push('--color', 'never');
        for (const t of TOOLS) if (names.has(t)) args.push('--disable', t);
        const result = await this.tool.run([...args, '-'], { cwd, signal, input: fullPrompt(context) });
        if (result.code !== 0) throw this.tool.problem(result);
        if (!fs.existsSync(answer) || fs.statSync(answer).size > 50_000) throw new ProviderError('bad_output', 'gave an answer Vortex cannot use');
        return fs.readFileSync(answer, 'utf8');
      }),
    );
  }
}
