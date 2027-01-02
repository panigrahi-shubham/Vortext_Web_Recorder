/** An error that the connected AI may read: a code and plain words. */
export class AgentError extends Error {
  constructor(readonly code: string, message: string) { super(message); }
}
export const bad = (message: string) => new AgentError('BAD_INPUT', message);
