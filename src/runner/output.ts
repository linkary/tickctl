import { appendFile, readFile, rename, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { atomicWrite, jobDir } from '../paths.js';
import type { RunRecord } from '../runner.js';

const HALF = 32 * 1024;
const MAX_LOG = 5 * 1024 * 1024;
const MAX_HISTORY = 500;

/** Drain both pipes even after the cap, keeping the beginning and the final diagnostics. */
export function captureOutput() {
  let first = Buffer.alloc(0);
  let last = Buffer.alloc(0);
  let skipped = 0;

  function write(chunk: Buffer) {
    const split = Math.min(chunk.length, HALF - first.length);
    if (split) first = Buffer.concat([first, chunk.subarray(0, split)]);
    if (split === chunk.length) return;
    const tail = Buffer.concat([last, chunk.subarray(split)]);
    skipped += Math.max(0, tail.length - HALF);
    last = tail.subarray(-HALF);
  }

  function text() {
    if (!skipped) return Buffer.concat([first, last]).toString();
    return `${first}\n[tickctl omitted ${skipped} bytes]\n${last}`;
  }
  return { write, text };
}

function missing(error: NodeJS.ErrnoException): '' {
  if (error.code !== 'ENOENT') throw error;
  return '';
}

export async function history(name: string, limit: number): Promise<RunRecord[]> {
  const raw = await readFile(join(jobDir(name), 'history.json'), 'utf8').catch(missing);
  const records: RunRecord[] = raw ? JSON.parse(raw) : [];
  return records.slice(0, limit);
}

function tail(text: string, limit: number) {
  if (!text || limit <= 0) return { text: '', count: 0 };
  const end = text.endsWith('\n') ? text.length - 1 : text.length;
  let index = end;
  let count = 0;
  while (index >= 0 && count < limit) {
    index = index === 0 ? -1 : text.lastIndexOf('\n', index - 1);
    count++;
  }
  return { text: text.slice(index + 1, end), count };
}

export async function logs(name: string, limit: number): Promise<string> {
  const file = join(jobDir(name), 'output.log');
  const current = tail(await readFile(file, 'utf8').catch(missing), limit);
  if (current.count >= limit) return current.text;
  const prior = tail(await readFile(`${file}.1`, 'utf8').catch(missing), limit - current.count);
  return prior.count && current.count
    ? `${prior.text}\n${current.text}`
    : prior.text || current.text;
}

// The caller holds the per-job run lock through rotation and history replacement.
export async function saveRun(name: string, record: RunRecord, output: string) {
  const { startedAt, trigger, exitCode, durationMs, timedOut } = record;
  const header = `[${startedAt}] ${trigger} exit=${exitCode} ${durationMs}ms${timedOut ? ' timeout' : ''}\n`;
  const entry = header + output + (output && !output.endsWith('\n') ? '\n' : '');
  const file = join(jobDir(name), 'output.log');
  const previous = await stat(file).catch(missing);
  if (previous && previous.size + Buffer.byteLength(entry) > MAX_LOG) {
    await rename(file, `${file}.1`);
  }
  await appendFile(file, entry, { mode: 0o600 });
  const records = [record, ...(await history(name, MAX_HISTORY - 1))];
  await atomicWrite(join(jobDir(name), 'history.json'), JSON.stringify(records) + '\n');
}
