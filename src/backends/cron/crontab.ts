import { isUtf8 } from 'node:buffer';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { validateName } from '../../job.js';

function crontab(content?: string): Promise<string> {
  const read = content === undefined;
  const flag = read ? '-l' : '-';
  const options = {
    timeout: 10_000,
    encoding: 'buffer' as const,
    env: { ...process.env, LC_ALL: 'C' },
  };
  return new Promise((resolve, reject) => {
    const child = execFile('crontab', [flag], options, (error, stdout, stderr) => {
      const message = stderr.toString().trim();
      if (error) {
        // Cronie/Vixie and BusyBox report an absent per-user table differently.
        const absent =
          /^no crontab for .+$/.test(message) ||
          /^crontab: can't open '[^/'\n]+': No such file or directory$/.test(message);
        if (read && error.code === 1 && !stdout.length && absent) return resolve('');
        return reject(new Error(`crontab ${flag}: ${message || error.message}`));
      }
      if (!isUtf8(stdout)) return reject(new Error('Cannot safely edit a non-UTF-8 crontab.'));
      resolve(stdout.toString());
    });
    if (!read) child.stdin!.on('error', reject).end(content);
  });
}

function quote(arg: string): string {
  if (/[\0\r\n]/.test(arg)) throw new Error('Cron arguments must be single-line strings.');
  if (/^[a-zA-Z0-9._/:-]+$/.test(arg)) return arg;
  // Cron processes \% before the shell parses quotes. Keep literal backslashes
  // in separate quoted segments so they cannot consume the percent escape.
  return arg
    .split('\\')
    .map((part) => "'" + part.replaceAll("'", "'\\''").replaceAll('%', '\\%') + "'")
    .join("'\\'");
}

const prefix = '# tickctl:';
const marker = (name: string, line: string) =>
  prefix +
  name +
  ':' +
  createHash('sha256')
    .update(name + '\n' + line)
    .digest('hex');

export function entry(name: string, expression: string, argv: string[]): string {
  const line = [expression, ...argv.map(quote)].join(' ');
  return marker(validateName(name), line) + '\n' + line;
}

// A marker owns precisely one line. Verify both before replacing either, so
// deleting a line by hand cannot cause the next unrelated job to be removed.
function indexEntries(lines: string[]): Map<string, number> {
  const entries = new Map<string, number>();
  for (const [index, comment] of lines.entries()) {
    if (!comment.trimStart().startsWith(prefix)) continue;
    const [, name] = comment.split(':');
    const line = lines[index + 1];
    if (!name || !line || entries.has(name) || marker(name, line) !== comment) {
      throw new Error(
        `Damaged or duplicate tickctl entry on crontab line ${index + 1}. Check crontab -l.`,
      );
    }
    entries.set(validateName(name), index);
  }
  return entries;
}

export async function active(): Promise<Set<string>> {
  return new Set(indexEntries((await crontab()).split('\n')).keys());
}

export async function replace(name: string, next?: string): Promise<void> {
  const original = await crontab();
  const lines = original.split('\n');
  const index = indexEntries(lines).get(name);
  if (index === undefined) {
    if (!next) return;
    if (lines.at(-1) === '') lines.pop();
    lines.push(next);
  } else {
    lines.splice(index, 2, ...(next ? [next] : []));
  }
  const text = lines.join('\n');
  const updated = text && !text.endsWith('\n') ? text + '\n' : text;
  if (updated !== original) await crontab(updated);
}
