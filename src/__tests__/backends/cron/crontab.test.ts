import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { cron } from '../../../backends/cron/backend.js';
import type { Job } from '../../../job.js';

const job: Job = {
  name: 'example',
  command: ['/mock/report'],
  schedule: '5m',
  cwd: '/mock',
  paused: false,
  timeoutMs: 0,
  notify: false,
  path: '/mock',
};
const argv = ['/mock/node', '/mock/tickctl', 'run', job.name];
const before = '\n# My jobs\n\nMAILTO=""\n';
const after = '0 2 * * * /mock/unrelated\n\n';
const block = cron.preview(job, argv);
let dir: string;
let table: string;

beforeAll(async () => {
  const data = '/tmp/tickctl/data';
  await mkdir(data, { recursive: true });
  dir = await mkdtemp(join(data, 'fake-cron-'));
  table = join(dir, 'table');
  // The test PATH contains only our stub, even if its installation fails.
  vi.stubEnv('PATH', dir);
  vi.stubEnv('TEST_TABLE', table);
  await writeFile(
    join(dir, 'crontab'),
    `#!/bin/sh
[ "$LC_ALL" = C ] || exit 3
case "$1" in
  -l)
    if [ "$FAKE_FAIL" = busybox ]; then echo "crontab: can't open 'demo': No such file or directory" >&2; exit 1; fi
    if [ "$FAKE_FAIL" = spool ]; then echo "crontab: can't open '/var/spool/cron': No such file or directory" >&2; exit 1; fi
    if [ "$FAKE_FAIL" = read ]; then echo 'permission denied' >&2; exit 1; fi
    if [ ! -f "$TEST_TABLE" ]; then echo 'no crontab for demo' >&2; exit 1; fi
    /bin/cat "$TEST_TABLE" ;;
  -)
    if [ "$FAKE_FAIL" = write ]; then echo 'install failed' >&2; exit 2; fi
    /bin/cat > "$TEST_TABLE" ;;
  *) exit 4 ;;
esac
`,
    { mode: 0o700 },
  );
});

beforeEach(async () => {
  vi.stubEnv('FAKE_FAIL', '');
  await rm(table, { force: true });
});

afterAll(async () => {
  vi.unstubAllEnvs();
  if (dir) await rm(dir, { recursive: true, force: true });
});

describe('user crontab', () => {
  it('distinguishes an empty BusyBox user table from a missing spool directory', async () => {
    vi.stubEnv('FAKE_FAIL', 'busybox');
    expect(await cron.active()).toEqual(new Set());
    vi.stubEnv('FAKE_FAIL', 'spool');
    await expect(cron.apply(job, argv)).rejects.toThrow(/spool/);
    await expect(readFile(table)).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('handles a new table, changes the live interval, and removes idempotently', async () => {
    expect(await cron.active()).toEqual(new Set());
    await cron.remove(job.name);
    await expect(readFile(table)).rejects.toMatchObject({ code: 'ENOENT' });
    await cron.apply(job, argv);
    expect(await readFile(table, 'utf8')).toBe(block + '\n');
    expect(await cron.active()).toEqual(new Set([job.name]));
    await cron.apply({ ...job, schedule: '10m' }, argv);
    const edited = await readFile(table, 'utf8');
    expect(edited).toContain('*/10 * * * * /mock/node');
    expect(edited).not.toContain('*/5');
    await cron.remove(job.name);
    await cron.remove(job.name);
    expect(await readFile(table, 'utf8')).toBe('');
  });

  it('preserves adjacent unrelated lines, blank lines, and similarly named jobs', async () => {
    const another = cron.preview({ ...job, name: 'example.2' }, [...argv, 'two']);
    const adjacent = before + another + '\n';
    await writeFile(table, adjacent + block + '\n' + after);
    await cron.apply({ ...job, schedule: '09:15' }, argv);
    expect(await cron.active()).toEqual(new Set(['example.2', job.name]));
    await cron.remove(job.name);
    expect(await readFile(table, 'utf8')).toBe(adjacent + after);
  });

  it('adds exactly one separator when an existing table lacks its final newline', async () => {
    const original = '# Existing table';
    await writeFile(table, original);
    await cron.apply(job, argv);
    expect(await readFile(table, 'utf8')).toBe(original + '\n' + block + '\n');
  });

  it('leaves intact text untouched for no-op changes', async () => {
    await writeFile(table, before + block + '\n' + after);
    vi.stubEnv('FAKE_FAIL', 'write');
    await cron.apply(job, argv);
    await cron.remove('not-found');
  });

  it.each([block.split('\n')[0], block + '\n' + block, block.replace('*/5', '*/6')])(
    'refuses malformed, duplicate or edited ownership markers',
    async (text) => {
      const original = text + '\n' + after;
      await writeFile(table, original);
      await expect(cron.remove(job.name)).rejects.toThrow(/Damaged or duplicate/);
      await expect(cron.apply(job, argv)).rejects.toThrow(/Damaged or duplicate/);
      expect(await readFile(table, 'utf8')).toBe(original);
    },
  );

  it('does not overwrite data when reading fails', async () => {
    await writeFile(table, after);
    vi.stubEnv('FAKE_FAIL', 'read');
    await expect(cron.apply(job, argv)).rejects.toThrow('permission denied');
    expect(await readFile(table, 'utf8')).toBe(after);
  });

  it('does not corrupt non-UTF-8 crontabs', async () => {
    const original = Buffer.from([35, 32, 255, 10]);
    await writeFile(table, original);
    await expect(cron.apply(job, argv)).rejects.toThrow(/UTF-8/);
    expect(await readFile(table)).toEqual(original);
  });

  it('reports failed installations', async () => {
    vi.stubEnv('FAKE_FAIL', 'write');
    await expect(cron.apply(job, argv)).rejects.toThrow('install failed');
  });
});

describe('rendering an invocation', () => {
  it('quotes exact arguments across both cron percent expansion and /bin/sh', async () => {
    const args = ['has space', "it\'s", '100%', 'A\\%B', '\\\\', 'a\tb', '$HOME', '', '双语'];
    const rendered = cron.preview(job, ['/usr/bin/printf', '%s\\n', ...args]);
    const command = rendered.split('\n')[1].slice('*/5 * * * * '.length);
    expect(command).not.toMatch(/(^|[^\\])%/);
    const shellInput = command.replaceAll('\\%', '%');
    const { stdout } = await promisify(execFile)('/bin/sh', ['-c', shellInput]);
    expect(stdout).toBe(args.join('\n') + '\n');
  });

  it.each(['a\nb', 'a\rb', 'a\0b'])('rejects invalid argument %s', (text) => {
    expect(() => cron.preview(job, [...argv, text])).toThrow(/single-line/);
  });

  it.each([{ keepAlive: true }, { runAtLoad: true }, { watchPaths: ['/mock'] }])(
    'rejects macOS-specific triggers',
    (options) => expect(() => cron.preview({ ...job, ...options }, argv)).toThrow(/macOS/),
  );
});
