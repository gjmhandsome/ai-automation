/** Each step receives the last committed string and computes its replacement. */
export interface Step {
  readonly id: string;
  readonly approval?: boolean;
  run(input: string): string | Promise<string>;
}

export type StepStatus = 'pending' | 'running' | 'waiting' | 'completed' | 'failed' | 'rejected';

export interface StepResult {
  readonly id: string;
  readonly status: StepStatus;
  /** Counts entries into the callback, excluding time spent waiting for approval. */
  readonly attempts: number;
  readonly error?: string;
}

export type RunStatus = 'scheduled' | 'running' | 'waiting' | 'completed' | 'failed' | 'rejected';

export interface RunResult {
  readonly id: string;
  /** One scheduled occurrence, in milliseconds since the Unix epoch. */
  readonly dueAt: number;
  readonly status: RunStatus;
  /** Initial input or the most recent successful output, including across retries. */
  readonly value: string;
  readonly steps: readonly StepResult[];
}

export interface FormatterOptions {
  readonly format?: 'markdown' | 'plain';
  readonly timeoutMs?: number;
}
