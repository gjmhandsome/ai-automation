import { open } from 'node:fs/promises';
import { parseArgs } from 'node:util';
import { decide, inspect, materialize, stage } from '../src/checkpoint.ts';
import { prepare } from './demo.ts';

const usage = [
  'Usage: node examples/recovery.ts COMMAND DIRECTORY [ARG] [--json]',
  '  prepare NEW_DIRECTORY [FILE]    Freeze LN-numbered changes, defaulting to the sample',
  '  status DIRECTORY               Show state, run ID and committed events',
  '  review DIRECTORY               Print the stored input and its run ID',
  '  approve DIRECTORY RUN_ID       Approve local formatting of this run',
  '  reject DIRECTORY RUN_ID        Decline local formatting permanently',
  '  format DIRECTORY               Store a local draft, or return the previous result',
  '  draft DIRECTORY                Print the completed draft',
  '  format accepts --interrupt before-commit or --interrupt after-commit to exit with 75.',
].join('\n');

async function load(path?: string) {
  const handle = await open(path ?? new URL('./changes.txt',import.meta.url),'r');
  try {
    const stat = await handle.stat();
    if (!stat.isFile() || stat.size > 64 * 1024) throw new Error();
    const bytes = Buffer.alloc(stat.size + 1);
    let count = 0;
    while (count < bytes.length) {
      const part = await handle.read(bytes, count, bytes.length - count);
      if (!part.bytesRead) break;
      count += part.bytesRead;
    }
    if (count !== stat.size) throw new Error();
    return prepare(new TextDecoder('utf-8',{fatal:true}).decode(bytes.subarray(0,count)));
  } finally { await handle.close(); }
}

async function main() {
  const { values, positionals } = parseArgs({ allowPositionals:true, options: {
    json:{type:'boolean'}, interrupt:{type:'string'}, help:{type:'boolean',short:'h'},
  } });
  if (values.help) return console.log(usage);
  const [action,directory,arg] = positionals;
  const phase = values.interrupt;
  if (!action || !directory || positionals.length > 3
      || (phase !== undefined && (action !== 'format' || !['before-commit','after-commit'].includes(phase)))) throw new Error();

  let saved: boolean | undefined;
  if (action === 'prepare') stage(directory, await load(arg));
  else if (action === 'approve' || action === 'reject') {
    if (!arg) throw new Error();
    decide(directory,arg,action === 'approve');
  } else if (arg !== undefined) throw new Error();
  else if (action === 'format') {
    const result = await materialize(directory, point => {
      // Only this explicit demonstration mode exits between writes and acknowledgement.
      if (phase === point) process.exit(75);
    });
    saved = result.saved;
  } else if (!['review','draft','status'].includes(action)) throw new Error();

  const { id,state,history,prepared,draft } = inspect(directory);
  if (action === 'draft' && !draft) throw new Error();
  const text = action === 'draft' ? draft : action === 'review' ? prepared : undefined;
  if (values.json) return console.log(JSON.stringify({id,state,history,saved,text}));
  if (text) console.log(text);
  if (action !== 'draft') {
    console.log('Run ' + id + ' · ' + state);
    console.log('Committed · ' + history.join(' → '));
    if (saved !== undefined) console.log(saved ? 'Saved one local draft.' : 'Reused the stored draft.');
  }
}

if (import.meta.main) main().catch(() => {
  console.error('Cannot complete this step. Check the run ID, status, local input and directory.\n' + usage);
  process.exitCode = 2;
});
