import { createAgent, type AgentOptions } from '../../src/agent';
import { emptyProject } from './project';

/** The tools of the MCP server without the wire, and a person who answers in the Vortex window. */
export function agentIn(name: string, options: Partial<AgentOptions> = {}) {
  const root = emptyProject(name), agent = createAgent({ root, headless: true, askMs: 8000, ...options });
  const press = async (label: string) => {
    for (let i = 0; !agent.window.page() && i < 100; i++) await new Promise((r) => setTimeout(r, 50));
    await agent.window.page()!.getByRole('button', { name: label }).first().click({ timeout: 10_000 });
  };
  const call = (tool: string, body: object = {}): Promise<any> => agent.call(tool, body as Record<string, unknown>);
  return {
    root, agent, call, press, code: async (tool: string, body: object = {}) => { try { await call(tool, body); return 'no error'; } catch (e) { return (e as { code?: string }).code; } },
    /** Calls a tool while the person presses a button. */
    answered: async (label: string, tool: string, body: object = {}) => { const r = call(tool, body); await press(label); return r; },
  };
}
