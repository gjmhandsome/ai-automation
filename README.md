# AI Automation Toolkit

**How can a release workflow recover from a failed step without repeating all the work a reviewer already approved?**

This TypeScript toolkit schedules a sequence of callbacks, pauses for approval and retries a failed step from the last successful result. The [Release Brief example](examples/demo.ts) turns three local change records into a Markdown draft. It uses a separate Node.js formatter and prints the draft in your terminal. No service account, model, publishing destination or network connection is needed to run it.

## Try a restart

What happens when a worker commits a draft and exits before the caller sees a success message? The [process recovery example](docs/recovery.md) stores an approval and a local draft in SQLite. Four workers can race to save it. Only one commits a new draft.

Run `node --test tests/recovery.test.mjs` on Node.js 24.12+ to interrupt real child processes before and after commit. The tests also race an approval against a rejection. The formatter may run more than once. The one-result guarantee ends at the local database.

## Run the in-memory example

Use Node.js 24.12+ with native TypeScript support. The demo has no install step.

```sh
git clone https://github.com/gjmhandsome/ai-automation.git
cd ai-automation
node examples/demo.ts
```

The default run grants the formatting step approval automatically for this local example. Use `--review` to inspect the records and decide yourself.

```sh
node examples/demo.ts --review
node examples/demo.ts --retry
node examples/demo.ts --review --retry
```

During review, type `y` to allow the formatter to read the prepared records. Any other answer, an empty line or closed input rejects the run. Rejection exits with status 1 and produces no draft.

The [change list](examples/changes.txt) describes Leafnote, a fictional command-line notebook. Each sample ID stays with its record so you can compare the terminal output with the input file.

```markdown
# Release Brief (draft)

- LN-01 · Export now defaults to JSON. Use --format markdown for Markdown.
- LN-02 · Export writes to standard output. Use --output FILE to choose a destination.
- LN-03 · Add --images to include image attachments as file paths.
```

## Follow a scheduled run

```mermaid
flowchart TD
  input[Local change records] --> scheduled[Schedule one run]
  scheduled --> tick{Due at this tick?}
  tick -->|No| scheduled
  tick -->|Yes| prepare[Validate IDs and prepare text]
  prepare --> review{Approve formatting?}
  review -->|Reject| stop[Run rejected]
  review -->|Approve| format[Format in a child process]
  format -->|Success| draft[Print a local draft]
  format -->|Failure| failed[Keep prepared text]
  failed -->|Retry approved step| format
```

1. `schedule(input, dueAt)` creates one run. The caller supplies time in milliseconds since the Unix epoch. The demo advances a simulated clock to one millisecond before the deadline, then to the deadline. A host application calls `tick(now)` whenever it wants to check for work.
2. The preparation step checks the input and rejects duplicate change IDs. The workflow stores its output before pausing. `get(id)` returns the run's current value and an attempt count for each step.
3. `resume(id, true)` permits the [formatter](examples/format.mjs) to run. The toolkit starts a fixed Node.js script, passes the data over standard input and reads the formatted text from standard output. `resume(id, false)` ends the run.
4. `--retry` simulates one failure just before the child process starts. `retry(id)` reuses the prepared input and the existing approval. The trace shows one preparation attempt and two formatting attempts. The script itself runs once.

## Use the workflow API

Run this snippet from the repository root to request plain text. The `true` decision models an approval from your application.

```sh
node --input-type=module <<'JS'
import { Workflow, runFormatter } from './src/index.ts';

const flow = new Workflow()
  .step({ id: 'trim', run: text => text.trim() })
  .step({
    id: 'format',
    approval: true,
    run: text => runFormatter(text, { format: 'plain' }),
  });

const id = flow.schedule('  Add a preview command.  ', 100);
await flow.tick(100);
console.log(flow.get(id).status);
const result = await flow.resume(id, true);
console.log(result.value);
JS
```

See the [public types](src/types.ts) and [architecture](docs/architecture.md) for the state transitions and formatter limits.

## Verify

```sh
npm ci --ignore-scripts
npm run verify
```

Verification runs strict TypeScript checks, the [automated tests](tests/) and the default demo. The tests exercise concurrent ticks, approval and rejection, retry behavior, child-process limits and both Markdown and plain-text output.

## Boundaries and next steps

- The generic workflow stores state and approvals in memory. The separate [release checkpoint](src/checkpoint.ts) persists only the prepared input, decision, draft and committed history for this specific example. The caller owns the clock, reviewer identity and decision policy.
- A workflow with multiple approval steps requires the reviewed step ID as the third argument, e.g. `resume(id, true, 'format')`. Save this ID with the review request so a repeated decision cannot approve a later step.
- Use trusted callbacks and reviewed input. The formatter preserves Markdown in the supplied text. Check the draft before sharing it. Retrying cannot undo an external action that completed before a callback failed.
- The example uses deterministic formatting. [AgentLab](https://github.com/gjmhandsome/agentlab) explores communication and scheduling across agents. A host could supply an AgentLab result as input to a review step. The two repositories run independently.

Before adding a publishing connector, design a way to reconcile an interrupted request with the remote service. A local commit cannot guarantee that a separate external action happened once.

[Contributing](CONTRIBUTING.md) · [MIT license](LICENSE)
