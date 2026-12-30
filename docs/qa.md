# Release check

On Node 26.15.1, a clean `npm ci --ignore-scripts` followed by `npm run verify` passed strict type checking, 15 tests and the offline walkthrough.

- [Workflow tests](../tests/workflow.test.mjs) cover time boundaries, duplicate polls, simultaneous and delayed decisions across review steps, isolated snapshots, input validation, failed steps, retries and independent runs.
- [Integration tests](../tests/integration.test.mjs) execute a real local child process. They check both output formats, UTF-8 input, byte limits, timeout handling, interactive rejection on closed input and draft consistency after a retry.
- Run `node examples/demo.ts --review --retry`, then type `y`. The first formatting attempt fails deliberately. The prepared input survives, preparation runs once and formatting succeeds on its second attempt.

The fixture runs on a simulated clock. This check covers one process, with no external delivery, model calls or durable scheduling.
