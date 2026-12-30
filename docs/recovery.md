# What if the worker stops just after commit?

The formatter has finished. A worker stores a draft and then exits before the caller receives a success message. The caller cannot tell whether the write happened. Retrying should retrieve the same local draft without asking the reviewer to start again.

[Checkpoint implementation](../src/checkpoint.ts) · [Command line](../examples/recovery.ts) · [Failure and concurrency tests](../tests/recovery.test.mjs)

## Reproduce two interruptions

Run the following commands in the repository root on Node.js 24.12 or later. The exercise uses the built-in [SQLite module](https://nodejs.org/api/sqlite.html), a local working directory and a deterministic formatter. Node may print an experimental API notice.

```sh
node examples/recovery.ts prepare recovery-trial
node examples/recovery.ts review recovery-trial
```

Read the stored input and copy the run ID shown below it. Replace `RUN_ID` with that ID. To decline, use `reject` in place of `approve`. Rejection ends the run.

```sh
node examples/recovery.ts approve recovery-trial RUN_ID
```

Run each interruption separately. Each command with `--interrupt` deliberately exits the Node.js process with code 75 at the named point. The following status command runs in a new process.

```sh
node examples/recovery.ts format recovery-trial --interrupt before-commit
node examples/recovery.ts status recovery-trial
```

Expect `approved`, with two recorded transitions. Now interrupt the retry after its commit.

```sh
node examples/recovery.ts format recovery-trial --interrupt after-commit
node examples/recovery.ts status recovery-trial
node examples/recovery.ts format recovery-trial
node examples/recovery.ts draft recovery-trial
```

Expect `completed` and a single `draft_saved` entry. The last format request prints `Reused the stored draft.` The draft command prints Markdown. No remote service is contacted.

### Observations

| Failure or race | What persisted | Outcome on the next call |
| --- | --- | --- |
| Stop after both SQL writes but before commit | Prepared input and approval | A worker may format again |
| Stop after commit but before acknowledgement | One draft and one draft event | A retry returns the stored draft |
| One approval races one rejection | One decision | The other decision fails |
| Four workers format the same approved input | One draft and one draft event | One worker reports a new save, three report reuse |

Run `node --test tests/recovery.test.mjs` to reproduce all four scenarios in temporary directories. The tests use separate Node.js processes, real SQLite files and the bundled formatter. They also cover a changed source file, a stale ID, a rejected run, unsupported versions and rollback when a callback throws. Process exit models a lost worker. Power loss, disk failure and distributed consensus are outside this exercise.

## Why this boundary works

1. **Bind approval to a frozen input.** Preparation creates a new directory, stores a run ID and saves the prepared records. Review reads the saved records. Editing the source later has no effect on this run. A decision needs the same run ID and a waiting state.
2. **Keep subprocess work outside the write transaction.** Formatting may be repeated by two workers. Both read the same approved text. Neither holds the database write lock while the child process runs.
3. **Recheck before saving.** [BEGIN IMMEDIATE](https://www.sqlite.org/lang_transaction.html) obtains a write transaction. The worker rereads the ID, input and state. If another worker finished first, it returns the existing draft. Otherwise it writes the result and event together, then commits. The schema permits a single release row and one entry per transition.
4. **Handle an ambiguous acknowledgement.** Read the checkpoint again after an interrupted call. Avoid using an exit code to infer whether the draft was committed.

The guarantee concerns one committed result per prepared directory. It does not imply one formatter invocation. A payment, message or remote publication would need its own duplicate handling and a way to reconcile an uncertain result. This example intentionally has no external delivery step.

## Inputs and trust

- Supply an optional file after the new directory in `prepare`. See the [sample](../examples/changes.txt). Use unique `LN-<digits>` IDs, whitespace and a description on each line. Input is limited to 64 KiB of UTF-8. Prepared content must fit 60 KiB and 1,024 lines.
- `status` and `--json` show the run ID and committed transitions. Only `review` and `draft` print the stored text. Invalid inputs, unknown versions and conflicting decisions exit with 2. For an ordinary failure, check status before retrying.
- Use a trusted local directory on a single host. The database stores the text in plain form. Its run ID identifies the input and does not authenticate a reviewer. Anyone with write access can alter the file. Avoid shared network filesystems and private input in examples.
- This versioned checkpoint is specific to the release brief. The generic [Workflow](../src/index.ts) still keeps callbacks and scheduling state in memory. No worker or scheduler runs in the background.
