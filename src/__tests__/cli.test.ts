import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { cron } from '../backends/cron/backend.js';
import { main } from '../cli.js';
import { configDir } from '../paths.js';

let home: string;
let table: string;

beforeEach(async () => {
  const dir = '/tmp/tickctl/data';
  await mkdir(dir, { recursive: true });
  home = await mkdtemp(join(dir, 'cli-'));
  table = join(home, 'crontab.txt');
  vi.stubEnv('HOME', home);
  vi.stubEnv('PATH', home);
  await writeFile(table, '0 8 * * * /mock/unrelated\n');
  await writeFile(
    join(home, 'crontab'),
    `#!/bin/sh
case "$1" in
  -l) /bin/cat "$HOME/crontab.txt" ;;
  -) /bin/cat > "$HOME/crontab.txt" ;;
  *) exit 1 ;;
esac
`,
    { mode: 0o700 },
  );
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(async () => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  await rm(home, { recursive: true, force: true });
});

async function cli(...args: string[]) {
  const out = vi.mocked(console.log).mockClear();
  const err = vi.mocked(console.error).mockClear();
  const code = await main(['--json', ...args], async () => cron);
  const lines = [...out.mock.calls, ...err.mock.calls];
  expect(lines).toHaveLength(1);
  return { code, data: JSON.parse(lines[0][0]) };
}

const create = [
  'set',
  'sample',
  '5m',
  '--timeout',
  '15s',
  '--',
  process.execPath,
  '-e',
  'console.log(process.argv[1])',
  '--',
  'literal --json $(value)',
];

it('runs a complete job lifecycle, passing literal arguments and keeping unrelated entries', async () => {
  const before = await readFile(table, 'utf8');
  const preview = await cli('--dry-run', ...create);
  expect(preview.data.trigger).toContain('*/5 * * * *');
  expect(await readFile(table, 'utf8')).toEqual(before);
  expect((await cli(...create)).code).toBe(0);
  expect((await cli('get', 'sample')).data).toMatchObject({
    name: 'sample',
    timeoutMs: 15000,
    status: 'active',
    registered: true,
  });
  expect((await cli('pause', 'sample')).code).toBe(0);
  await cli('set', 'sample', '10m');
  expect((await cli('get', 'sample')).data).toMatchObject({ paused: true, registered: false });
  expect(await main(['_run', 'sample'])).toBe(0);
  expect((await cli('run', 'sample', '--dry-run')).code).toBe(0);
  expect((await cli('history', 'sample')).data).toEqual([]);
  await cli('resume', 'sample');
  const installed = await readFile(table, 'utf8');
  expect(installed).toContain('*/10 * * * *');
  expect(installed).not.toContain('$(value)');
  expect(await main(['_run', 'sample'])).toBe(0);
  expect((await cli('logs', 'sample', '-n', '1')).data.output).toEqual('literal --json $(value)');
  expect((await cli('run', 'sample')).data.trigger).toBe('manual');
  const recent = (await cli('history', 'sample')).data;
  expect(recent.map((r: { trigger: string }) => r.trigger)).toEqual(['manual', 'scheduled']);
  expect((await cli('doctor')).data.ok).toBe(true);
  await cli('rm', 'sample');
  expect(await readFile(table, 'utf8')).toEqual(before);
  expect((await cli('list')).data).toEqual([]);
  expect((await cli('history', 'sample')).data).toHaveLength(2);
});

it('reports command exit codes and continues diagnosis if another file is broken', async () => {
  await cli('set', 'sample', '09:30', '--', process.execPath, '-e', 'process.exitCode = 7');
  expect(await main(['_run', 'sample'])).toBe(7);
  expect((await cli('run', 'sample')).code).toBe(7);
  await cli('set', 'sample', '09:30', '--', process.execPath, '--version');
  expect((await cli('run', 'sample')).code).toBe(0);
  await writeFile(join(configDir(), 'broken.json'), '{');
  expect((await cli('list')).data).toMatchObject([
    { name: 'broken', status: 'error' },
    { name: 'sample', status: 'active' },
  ]);
  const { code, data } = await cli('doctor');
  expect(code).toBe(1);
  expect(data.issues).toEqual([
    expect.stringContaining('broken'),
    expect.stringContaining('scheduled run exited with 7'),
  ]);
});

it.each([
  ['rm', '../bad'],
  ['set', 'foo', '5m'],
  ['set', 'foo', '5m', '--'],
  ['set', 'foo', '24:10', '--', process.execPath],
  ['set', 'foo', '7m', '--', process.execPath],
  ['set', 'foo', '5m', '--timeout', '30d', '--', process.execPath],
  ['set', 'foo', '5m', '--', '/does/not/exist'],
  ['set', 'foo', '5m', '--keep-alive', '--', process.execPath],
  ['run', 'sample', '--', 'replaced'],
  ['logs', 'sample', '-n', '0'],
  ['rm', 'sample', '--notify'],
  ['list', '--bad-flag'],
])('rejects bad arguments for %s without installing a trigger', async (...args) => {
  const before = await readFile(table, 'utf8');
  const { code, data } = await cli(...args);
  expect(code).not.toBe(0);
  expect(data.error).toBeTruthy();
  expect(await readFile(table, 'utf8')).toEqual(before);
});
