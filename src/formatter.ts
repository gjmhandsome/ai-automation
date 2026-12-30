import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import type { FormatterOptions } from './types.ts';

const directory = new URL('../examples/', import.meta.url);
const script = fileURLToPath(new URL('format.mjs', directory));
const limit = 64 * 1024;

/** Only the bundled formatter is executable. The input travels over stdin. */
export async function runFormatter(input: string, options: FormatterOptions = {}): Promise<string> {
  const { format = 'markdown', timeoutMs = 5_000 } = options;
  if (typeof input !== 'string') throw new TypeError('Formatter input must be text');
  if (Buffer.byteLength(input) > limit) throw new RangeError('Formatter input limit exceeded');
  if (format !== 'markdown' && format !== 'plain') throw new TypeError('Unsupported format');
  if (!Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 2_147_483_647) {
    throw new RangeError('Invalid formatter timeout');
  }

  return new Promise<string>((resolve, reject) => {
    const child = spawn(process.execPath, [script, '--format', format], {
      cwd: directory, env: {}, shell: false, stdio: 'pipe', windowsHide: true,
    });
    let failure: string | undefined;
    let bytes = 0;
    const output: Buffer[] = [];
    const stop = (reason: string) => {
      if (failure) return;
      failure = reason;
      child.kill('SIGKILL');
    };
    const failed = () => stop('Formatter failed');
    const timer = setTimeout(() => stop('Formatter timed out'), timeoutMs);
    child.on('error', failed);
    child.stdin.on('error', failed);
    for (const stream of [child.stdout, child.stderr]) {
      stream.on('error', failed);
      stream.on('data', (chunk: Buffer) => {
        if (failure) return;
        bytes += chunk.length;
        if (bytes > limit) stop('Formatter output limit exceeded');
        else if (stream === child.stdout) output.push(chunk);
      });
    }
    // Wait for process termination and both output pipes to close before settling.
    child.once('close', code => {
      clearTimeout(timer);
      const text = Buffer.concat(output).toString('utf8').replace(/\r?\n$/, '');
      if (failure || code !== 0 || !text.trim()) reject(new Error(failure ?? 'Formatter failed'));
      else resolve(text);
    });
    child.stdin.end(input, 'utf8');
  });
}
