# Release check

On Node 26.15.1, `npm run verify` passed strict type checking, 23 tests and the offline walkthrough.

- [Workflow tests](../tests/workflow.test.mjs) cover time boundaries, duplicate polls, simultaneous and delayed decisions across review steps, isolated snapshots, input validation, failed steps, retries and independent runs.
- [Integration tests](../tests/integration.test.mjs) execute a real local child process. They check both output formats, UTF-8 input, byte limits, timeout handling, interactive rejection on closed input and draft consistency after a retry.
- Run `node examples/demo.ts --review --retry`, then type `y`. The first formatting attempt fails deliberately. The prepared input survives, preparation runs once and formatting succeeds on its second attempt.

The basic walkthrough runs on a simulated clock. The [recovery tests](../tests/recovery.test.mjs) use separate processes to check interruptions on both sides of commit, conflicting decisions and four workers sharing a local database. See [the reproduction guide](recovery.md). No external delivery, model calls or durable scheduling are involved.
