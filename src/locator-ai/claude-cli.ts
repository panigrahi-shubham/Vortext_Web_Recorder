// Claude Code, non-interactive (claude -p). It gets no tools: it can only answer.
import { CliTool } from './cli';
import { inEmptyFolder, type Command } from './process';
import { fullPrompt } from './prompt';
import { ProviderError, type Availability, type LocatorProvider, type SuggestContext } from './types';

export class ClaudeCliProvider implements LocatorProvider {
  readonly name = 'Claude Code';
  private readonly tool: CliTool;
  constructor(env: NodeJS.ProcessEnv, find?: () => Command | null) {
    this.tool = new CliTool('claude', this.name, env, find);
  }

  isAvailable(signal?: AbortSignal): Promise<Availability> {
    return this.tool.check(['--help'], ['--print', '--output-format', '--tools', '--strict-mcp-config', '--safe-mode', '--no-session-persistence'], ['auth', 'status'], signal);
  }

  async suggest(context: SuggestContext, signal: AbortSignal): Promise<string> {
    // no tools, no MCP servers, and (safe mode) no hooks, plugins, skills or CLAUDE.md
    const args = ['--print', '--output-format', 'json', '--tools', '', '--strict-mcp-config', '--safe-mode', '--no-session-persistence'];
    if (this.tool.has('--no-chrome')) args.push('--no-chrome');
    const result = await inEmptyFolder((cwd) => this.tool.run(args, { cwd, signal, input: fullPrompt(context) }));
    let answer: { is_error?: boolean; result?: unknown } | null = null;
    try {
      answer = JSON.parse(result.stdout);
    } catch {
      /* handled below */
    }
    if (result.code !== 0 || answer?.is_error) throw this.tool.problem(result);
    if (typeof answer?.result !== 'string') throw new ProviderError('bad_output', 'gave an answer Vortex cannot use');
    return answer.result;
  }
}
