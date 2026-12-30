# Scheduling and recovering a Release Brief

The [example](../examples/demo.ts) starts with a [local change list](../examples/changes.txt). The first step validates change IDs and prepares reviewable entries. The second needs approval before a separate Node.js process can format them into a release draft. The workflow ends when it returns that draft. It has no publishing step. Use `--review` for human approval. The default fixture run simulates a positive decision.

```mermaid
flowchart TD
  builder[Define ordered steps] --> scheduled[Schedule one occurrence]
  scheduled --> clock{Tick reaches due time?}
  clock -->|No| scheduled
  clock -->|Yes| prepare[Claim run and prepare changes]
  prepare --> checkpoint[Save reviewable input]
  checkpoint --> review{Reviewer decision}
  review -->|Reject| rejected[Rejected]
  review -->|Approve| child[Run local Node formatter]
  child -->|Success| result[Return draft]
  child -->|Failure| failed[Keep input and failed step]
  failed -->|Explicit retry| child
```

## The clock belongs to the caller

The [workflow builder](../src/index.ts) records the order of callbacks. Each receives the previous step's output. Step IDs identify checkpoints and attempt counts. The first scheduled run fixes the definition, so later runs use the same sequence.

- `schedule(input, dueAt)` queues one run and returns an ID. The time is a nonnegative integer in milliseconds since the Unix epoch.
- `tick(now)` claims all scheduled runs due at or before the supplied time. Claiming happens before awaiting a callback. Overlapping ticks therefore see different sets of work. The returned snapshots are ordered by due time. Runs can overlap, while steps within a run execute in order.
- `get(id)` returns a snapshot of one run. Inspect `status` before using `value`. A waiting or failed run holds the last successful value, which can still be review material.

The host may call `tick(Date.now())` from a timer or drive the clock with integers in a test. There is no background polling loop. A delayed tick picks up overdue runs. A second call to `schedule` creates a distinct occurrence even if the input and due time match.

## Checkpoints and decisions

The [public types](../src/types.ts) separate a run's status from each step's status. Only a successful callback replaces the current value and advances the cursor. The initial input remains available if the first callback fails.

| Current run status | Operation | Effect |
| --- | --- | --- |
| `scheduled` | Tick at or after the due time | Claim the run and start the first step. |
| `running` | Callback succeeds | Commit the output. Continue until completion, a failure or a review gate. |
| `waiting` | `resume(id, true)` | Execute the approved step. Waiting for a decision consumes no attempts. |
| `waiting` | `resume(id, false)` | Reject the run. The gated callback never starts. |
| `failed` | `retry(id)` | Reuse the last committed value and restart the failed step. The original approval still applies. |
| `completed` or `rejected` | Later tick | Leave the run unchanged. Schedule a new occurrence to process new input. |

The review gate trusts the host's decision. Applications must verify who can approve and show the current value before accepting a decision. A new input or a changed operation calls for a fresh review.

The table uses the single-gate shorthand. For workflows with multiple approval steps, capture the waiting step ID when presenting the review. Pass that same ID to `resume(runId, decision, stepId)`. A missing or mismatched ID leaves the workflow waiting. Do not look up a new step ID when handling a delayed response.

## Reproduce a failed attempt

Run this example from the repository root. It uses a fixed clock and simulates a transient failure before the first formatter call. The example approves its own local fixture. Use `node examples/demo.ts --review` to make the decision interactively.

```sh
node --input-type=module <<'JS'
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { Workflow, runFormatter } from './src/index.ts';

let failOnce = true;
const flow = new Workflow()
  .step({ id: 'prepare', run: input => input.trim() })
  .step({
    id: 'format',
    approval: true,
    run(input) {
      if (failOnce) {
        failOnce = false;
        throw new Error('Simulated interruption');
      }
      return runFormatter(input, { format: 'markdown' });
    },
  });

const id = flow.schedule(readFileSync('examples/changes.txt', 'utf8'), 100);
assert.deepEqual(await flow.tick(99), []);
await Promise.all([flow.tick(100), flow.tick(100)]);
const review = flow.get(id);
assert.equal(review.status, 'waiting');
const failed = await flow.resume(id, true);
assert.equal(failed.status, 'failed');
assert.equal(failed.value, review.value);
const final = await flow.retry(id);
assert.equal(final.status, 'completed');
assert.deepEqual(final.steps.map(step => step.attempts), [1, 2]);
console.log(final.value);
JS
```

## External tool boundary

The [adapter](../src/formatter.ts) starts the current Node executable with a fixed [formatter script](../examples/format.mjs). It passes the selected format as arguments and streams the change list through standard input. No shell evaluates change text. The formatter accepts `markdown` or `plain`. Output is read from standard output.

The adapter limits input to 64 KiB of UTF-8 and combined standard output and standard error to 64 KiB. Its default deadline is five seconds. A failed process, timeout or invalid result fails the step. The workflow records a generic error in the step snapshot to avoid echoing callback data. To investigate, invoke the formatter directly with a public test input. The child process runs trusted code with local permissions.

## Limits and extensions

- Runs and checkpoints live in the workflow instance. Process exit loses them. A durable implementation would save the workflow version, current value, cursor, approval and attempt history together.
- Duplicate ticks are safe within one instance. Multiple workers would need an atomic claim in shared storage. A retry can repeat side effects that happened before a failure. Use an idempotency key for any future external write.
- One tick can start every due run. A production scheduler with large batches would need a concurrency limit and a retention policy for finished runs.
- The example formats supplied changes deterministically. An optional summarizer could propose wording **before** the review gate while preserving change IDs for comparison. Keep the approved content as the input to the formatter.
