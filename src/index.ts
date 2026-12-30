import { randomUUID } from 'node:crypto';
import type { RunResult, RunStatus, Step, StepResult } from './types.ts';

export type * from './types.ts';
export { runFormatter } from './formatter.ts';

interface Run {
  readonly id: string;
  readonly dueAt: number;
  status: RunStatus;
  value: string;
  steps: StepResult[];
}

function checkTime(time: number): void {
  if (!Number.isSafeInteger(time) || time < 0) throw new RangeError('Expected nonnegative epoch milliseconds');
}

/** A linear workflow with one in-memory checkpoint per scheduled occurrence. */
export class Workflow {
  readonly #steps: Step[] = [];
  readonly #runs = new Map<string, Run>();

  step(step: Step): this {
    if (this.#runs.size) throw new Error('Cannot change a workflow after scheduling');
    if (!step) throw new TypeError('Invalid step definition');
    const { id, approval, run } = step;
    if (typeof id !== 'string' || !/^[A-Za-z][A-Za-z0-9_-]{0,63}$/.test(id)
        || typeof run !== 'function'
        || (approval !== undefined && typeof approval !== 'boolean')) {
      throw new TypeError('Invalid step definition');
    }
    if (this.#steps.some(item => item.id === id)) throw new Error('Duplicate step ID');
    this.#steps.push(Object.freeze({ id, approval, run }));
    return this;
  }

  schedule(input: string, dueAt: number): string {
    if (!this.#steps.length) throw new Error('At least one step is required');
    if (typeof input !== 'string' || !input.trim()) throw new TypeError('Expected nonempty input');
    checkTime(dueAt);
    const id = randomUUID();
    this.#runs.set(id, {
      id, dueAt, status: 'scheduled', value: input,
      steps: this.#steps.map(step => ({ id: step.id, status: 'pending', attempts: 0 })),
    });
    return id;
  }

  #find(id: string): Run {
    const run = this.#runs.get(id);
    if (!run) throw new Error('Unknown run');
    return run;
  }

  get(id: string): RunResult {
    return structuredClone(this.#find(id));
  }

  async tick(now: number): Promise<readonly RunResult[]> {
    checkTime(now);
    // Claim every due run synchronously, before any callback can trigger another poll.
    const due: Run[] = [];
    for (const run of this.#runs.values()) {
      if (run.status !== 'scheduled' || run.dueAt > now) continue;
      run.status = 'running';
      due.push(run);
    }
    due.sort((a, b) => a.dueAt - b.dueAt);
    return Promise.all(due.map(run => this.#advance(run)));
  }

  /** Bind the decision to the step the reviewer saw. Only single-gate flows may omit it. */
  async resume(id: string, approve: boolean, stepId?: string): Promise<RunResult> {
    const run = this.#find(id);
    if (typeof approve !== 'boolean') throw new TypeError('Expected an approval decision');
    if (run.status !== 'waiting') throw new Error('Run is not waiting for approval');
    const index = run.steps.findIndex(step => step.status === 'waiting');
    if (stepId === undefined && this.#steps.filter(step => step.approval).length > 1) {
      throw new Error('A step ID is required for workflows with multiple approvals');
    }
    if (stepId !== undefined && run.steps[index]?.id !== stepId) {
      throw new Error('The decision does not match the waiting step');
    }
    if (approve) return this.#advance(run);
    run.status = 'rejected';
    run.steps[index] = { ...run.steps[index]!, status: 'rejected' };
    return this.get(id);
  }

  async retry(id: string): Promise<RunResult> {
    const run = this.#find(id);
    if (run.status !== 'failed') throw new Error('Only a failed run can be retried');
    return this.#advance(run);
  }

  async #advance(run: Run): Promise<RunResult> {
    run.status = 'running';
    for (const [index, step] of this.#steps.entries()) {
      const previous = run.steps[index]!;
      if (previous.status === 'completed') continue;
      // A waiting step just received approval. A failed step already passed its gate.
      if (previous.status === 'pending' && step.approval) {
        run.status = 'waiting';
        run.steps[index] = { ...previous, status: 'waiting' };
        return this.get(run.id);
      }
      const attempt = { id: step.id, attempts: previous.attempts + 1 };
      run.steps[index] = { ...attempt, status: 'running' };
      try {
        // Defer even synchronous callbacks so concurrent retries observe the claim.
        const next = await Promise.resolve().then(() => step.run(run.value));
        if (typeof next !== 'string' || !next.trim()) throw new TypeError('Expected nonempty output');
        run.value = next;
        run.steps[index] = { ...attempt, status: 'completed' };
      } catch {
        run.status = 'failed';
        run.steps[index] = { ...attempt, status: 'failed', error: 'Step execution failed' };
        return this.get(run.id);
      }
    }
    run.status = 'completed';
    return this.get(run.id);
  }
}
