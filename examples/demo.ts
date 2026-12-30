import { readFile } from 'node:fs/promises';
import { stdin, stdout } from 'node:process';
import { createInterface } from 'node:readline';
import { Workflow, runFormatter, type RunResult } from '../src/index.ts';

export function prepare(records: string): string {
  const ids = new Set<string>();
  const lines = records.split(/\r\n?|\n/).map(line => line.trim()).filter(Boolean);
  if (!lines.length) throw new Error('Empty change list');
  return lines.map(line => {
    const match = /^(LN-\d+)\s+(.+)$/.exec(line);
    if (!match?.[1] || !match[2] || ids.has(match[1])) throw new Error('Invalid or duplicate change ID');
    ids.add(match[1]);
    return match[1] + ' · ' + match[2];
  }).join('\n');
}

async function review(input: string): Promise<boolean> {
  console.log('Prepared Leafnote changes\n' + input);
  const terminal = createInterface({ input: stdin, output: stdout });
  try {
    stdout.write('Allow the local formatter to read these changes? [y/N] ');
    for await (const answer of terminal) return answer.trim().toLowerCase() === 'y';
    return false;
  } finally {
    terminal.close();
  }
}

function trace(run: RunResult): void {
  const steps = run.steps.map(step => step.id + ' ' + step.status + ' (' + step.attempts + ')');
  console.log('Run ' + run.status + ' · ' + steps.join(' · '));
}

async function main(args: string[]): Promise<void> {
  if (args.some(arg => arg !== '--review' && arg !== '--retry') || new Set(args).size !== args.length) {
    console.error('Usage: node examples/demo.ts [--review] [--retry]');
    process.exitCode = 1;
    return;
  }
  const input = await readFile(new URL('./changes.txt', import.meta.url), 'utf8');
  let simulateFailure = args.includes('--retry');
  const flow = new Workflow()
    .step({id: 'prepare', run: prepare})
    .step({
      id: 'format', approval: true,
      run(value) {
        if (simulateFailure) {
          simulateFailure = false;
          console.log('Simulating a failure before starting the formatter.');
          throw new Error('Simulated failure');
        }
        return runFormatter(value, {format: 'markdown'});
      }
    });

  // Use a fixed simulated clock so every run demonstrates the same two ticks.
  const due = Date.UTC(2026, 0, 1, 9);
  const id = flow.schedule(input, due);
  await flow.tick(due - 1);
  trace(flow.get(id));
  await flow.tick(due);
  let run = flow.get(id);
  trace(run);
  if (run.status === 'waiting') {
    const interactive = args.includes('--review');
    if (!interactive) console.log('Demo approval granted for local formatting only.');
    run = await flow.resume(id, interactive ? await review(run.value) : true);
    trace(run);
  }
  if (args.includes('--retry') && run.status === 'failed' && !simulateFailure) {
    run = await flow.retry(id);
    trace(run);
  }
  if (run.status === 'completed') console.log('\n' + run.value);
  else process.exitCode = 1;
}

if (import.meta.main) main(process.argv.slice(2)).catch(() => {
  console.error('The walkthrough could not finish. Check the example files and run the tests.');
  process.exitCode = 1;
});
