import { stdin, stdout } from 'node:process';

// Trusted local formatter. Read records as text, with no command interpolation.
async function main() {
  const [flag, format, ...extra] = process.argv.slice(2);
  if (flag !== '--format' || !['markdown', 'plain'].includes(format) || extra.length) {
    throw new Error('Expected --format markdown or --format plain');
  }
  const chunks = [];
  let size = 0;
  for await (const chunk of stdin) {
    size += chunk.length;
    if (size > 64 * 1024) throw new Error('Input too large');
    chunks.push(chunk);
  }
  const lines = Buffer.concat(chunks).toString('utf8').split(/\r\n?|\n/).map(s => s.trim()).filter(Boolean);
  if (!lines.length) throw new Error('Empty change list');
  const markdown = format === 'markdown';
  const title = (markdown ? '# ' : '') + 'Release Brief (draft)';
  const body = lines.map(line => (markdown ? '- ' : '') + line).join('\n');
  stdout.write(title + '\n\n' + body + '\n');
}

main().catch(() => {
  console.error('Expected nonempty change records and --format markdown or --format plain.');
  process.exitCode = 1;
});
