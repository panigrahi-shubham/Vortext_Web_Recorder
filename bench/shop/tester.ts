// Stands in for the connected AI: it calls the tools of the MCP server and reads their answers. It decides nothing by
// itself; every expected result is written in cases.ts.
import { present } from '../../src/mcp/server';
import { AgentError } from '../../src/agent/errors';
import type { Agent } from '../../src/agent';
import { readAnswer, type ToolAnswer } from '../../test/support/mcp';

type Body = Record<string, unknown>;
export class Tester {
  texts: string[] = [];
  /** Problems that Vortex reported while working, without being asked. */
  reported: string[] = [];
  actions = 0;
  constructor(private agent: Agent, readonly url: string, private keep: (tool: string, a: ToolAnswer) => void = () => {}) {}

  async tool(name: string, body: Body = {}): Promise<ToolAnswer> {
    let a: ToolAnswer;
    try { a = readAnswer({ content: present(await this.agent.call(name, body)) }); }
    catch (e) { throw new Error(`${name}: ${e instanceof AgentError ? `${e.code}: ` : ''}${(e as Error).message}`); }
    this.keep(name, a);
    const page = a.data.after ?? (a.data.elements ? a.data : null);
    if (page) this.texts = page.elements as string[];
    for (const f of a.data.screen_problems ?? []) this.reported.push(`${f.flag}: ${f.what}`);
    return a;
  }
  open = (device: string, page: string) => this.tool('lock_device', { url: `${this.url}${page}`, device, picture: false });
  async act(action: string, more: Body = {}): Promise<ToolAnswer> {
    this.actions++;
    const a = await this.tool('do_action', { action, pictures: 'none', ...more });
    if (!a.own.action_done) throw new Error(`not done: ${a.text.slice(0, 300)}`);
    return a;
  }
  button = (name: string, more: Body = {}) => this.act('click', { locator: { by: 'role', role: 'button', name }, ...more });
  link = (name: string) => this.act('click', { locator: { by: 'role', role: 'link', name } });
  go = (page: string) => this.act('open_page', { url: `${this.url}${page}` });
  type = (label: string, text: string, by = 'label') => this.act('type', { locator: { by, value: label }, text });
  /** The button in the card or the row of one product. */
  inRow = (row: string, button: string, more: Body = {}) => this.act('click', { locator: { by: 'row', role: row === 'card' ? 'listitem' : 'row', row_text: more.product, inside: { by: 'role', role: 'button', name: button } }, ...Object.fromEntries(Object.entries(more).filter(([k]) => k !== 'product')) });
  async signIn() { await this.type('Username', 'standard_user', 'placeholder'); await this.act('type', { locator: { by: 'placeholder', value: 'Password' }, secret_name: 'TEST_SHOP_PASSWORD' }); await this.button('Login'); }
  says = (words: string) => this.texts.some((t) => t.includes(words));
  /** Words of all elements whose line matches, in the order of the page. */
  all = (pattern: RegExp) => this.texts.flatMap((t) => { const m = pattern.exec(t); return m ? [m[1]] : []; });
  async check(expected: Body[] = []): Promise<string[]> { const a = await this.tool('check_screen', { expected }); return (a.data.problems ?? []).map((p: { problem: string; sure: string; what: string }) => `${p.problem} (${p.sure}): ${p.what}`); }
}
