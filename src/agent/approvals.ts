// Questions for the person: an action that could pay, call, message, delete or post waits here until they answer in the
// Vortex window. Nothing that the AI can call answers a question.
import { randomUUID } from 'node:crypto';
import type { RiskKind } from './risk';

export const APPROVAL_TIMEOUT_MS = 5 * 60_000;

export interface Approval {
  id: string;
  kind: RiskKind;
  /** Plain words for the person: what would happen and why Vortex asks. */
  what: string;
  because: string;
  why: string | null;
  /** The exact action. An approval is good for this action only, once. */
  key: string;
  state: 'waiting' | 'allowed' | 'refused' | 'used';
  at: number;
}

export class Approvals {
  private all = new Map<string, Approval>();
  private waiters = new Map<string, Set<() => void>>();
  constructor(private readonly now: () => number = Date.now, private readonly changed: () => void = () => {}) {}

  ask(a: Pick<Approval, 'kind' | 'what' | 'because' | 'why' | 'key'>): Approval {
    this.sweep();
    const same = [...this.all.values()].find((x) => x.key === a.key && (x.state === 'waiting' || x.state === 'allowed'));
    if (same) return same;
    const made: Approval = { ...a, id: randomUUID(), state: 'waiting', at: this.now() };
    this.all.set(made.id, made);
    this.changed();
    return made;
  }

  /** Only the Vortex window calls this. */
  decide(id: string, allow: boolean): boolean {
    this.sweep();
    const a = this.all.get(id);
    if (a?.state !== 'waiting') return false;
    a.state = allow ? 'allowed' : 'refused';
    a.at = this.now();
    this.wake(id);
    this.changed();
    return true;
  }

  /** Resolves when the person answers, or after `ms`. */
  async wait(id: string, ms: number): Promise<Approval['state']> {
    if (this.all.get(id)?.state === 'waiting') {
      await new Promise<void>((resolve) => {
        const set = this.waiters.get(id) ?? new Set();
        const done = () => { clearTimeout(timer); set.delete(done); resolve(); };
        const timer = setTimeout(done, ms);
        this.waiters.set(id, set.add(done));
      });
    }
    return this.all.get(id)?.state ?? 'refused';
  }

  /** Spends an approval. False unless this exact action was allowed and has not been done yet. */
  use(id: unknown, key: string): boolean {
    this.sweep();
    const a = typeof id === 'string' ? this.all.get(id) : undefined;
    if (!a || a.state !== 'allowed' || a.key !== key) return false;
    a.state = 'used';
    return true;
  }

  waiting(): Approval[] { this.sweep(); return [...this.all.values()].filter((a) => a.state === 'waiting'); }
  drop(): void { for (const a of this.all.values()) { if (a.state === 'waiting') a.state = 'refused'; this.wake(a.id); } this.all.clear(); this.changed(); }

  private wake(id: string) { for (const f of [...(this.waiters.get(id) ?? [])]) f(); this.waiters.delete(id); }
  private sweep() { for (const a of this.all.values()) if (this.now() - a.at > APPROVAL_TIMEOUT_MS) { this.wake(a.id); this.all.delete(a.id); } }
}
