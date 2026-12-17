import { mkdir, mkdtemp, readFile, realpath, rm, stat, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Job } from '../job.js';
import { withLock } from '../lock.js';
import { jobDir } from '../paths.js';
import { history, logs, runJob } from '../runner.js';

let home: string;
const name = 'sample';
const makeJob = (command: string[], timeoutMs = 0): Job => ({
  name,
  command,
  schedule: '5m',
  cwd: home,
  path: dirname(process.execPath),
  timeoutMs,
  paused: false,
  notify: false,
});

beforeEach(async () => {
  const dir = '/tmp/tickctl/data';
  await mkdir(dir, { recursive: true });
  home = await mkdtemp(join(dir, 'runner-'));
  vi.stubEnv('HOME', home);
  expect(jobDir(name).startsWith(home + '/')).toBe(true);
});

afterEach(async () => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  await rm(home, { recursive: true, force: true });
});

describe('runJob', () => {
  it('uses literal argv, the saved working directory and the configured PATH', async () => {
    const args = ['two words', '$(echo example)', 'a;b', '--json'];
    const command = [
      'node',
      '-e',
      'console.log(JSON.stringify([process.cwd(), process.env.PATH, ...process.argv.slice(1)]))',
      ...args,
    ];
    const job = makeJob(command);
    expect(await history(name, 5)).toEqual([]);
    expect(await logs(name, 20)).toBe('');
    const result = await runJob(job, 'manual');
    expect(result).toMatchObject({ trigger: 'manual', exitCode: 0, timedOut: false });
    expect(JSON.parse(await logs(name, 1))).toEqual([await realpath(home), job.path, ...args]);
    expect((await stat(join(jobDir(name), 'output.log'))).mode & 0o777).toBe(0o600);
  });

  it('records both streams, startup errors and exit codes, newest first', async () => {
    const failed = makeJob([
      'node',
      '-e',
      'console.log("out"); console.error("err"); process.exitCode = 23',
    ]);
    const first = await runJob(failed, 'scheduled');
    const second = await runJob(makeJob(['/nonexistent/tickctl/missing']), 'manual');
    expect(first.exitCode).toBe(23);
    expect(second.exitCode).toBe(127);
    expect(await history(name, 1)).toEqual([second]);
    expect(await history(name, 10)).toEqual([second, first]);
    const text = await logs(name, 20);
    expect(text).toContain('out');
    expect(text).toContain('err');
    expect(text).toContain('ENOENT');
  });

  it('rejects an overlapping run and releases the lock afterwards', async () => {
    const job = makeJob(['node', '-e', 'setTimeout(() => {}, 100)']);
    const results = await Promise.allSettled([runJob(job, 'manual'), runJob(job, 'scheduled')]);
    expect(results.filter((item) => item.status === 'fulfilled')).toHaveLength(1);
    const rejected = results.find((item) => item.status === 'rejected');
    expect(rejected?.reason.message).toMatch(/Lock busy/);
    expect(await history(name, 10)).toHaveLength(1);
    expect((await runJob(makeJob(['/bin/sh', '-c', ':']), 'manual')).exitCode).toBe(0);
  });

  it.each([
    ['a shell waiting for a child', 'trap "" TERM; /bin/sleep 5; echo survivor'],
    ['a single process', 'trap "" TERM; exec /bin/sleep 5'],
    ['a child holding stdout after its parent exits', '(trap "" TERM; exec /bin/sleep 5) & wait'],
  ])('escalates only once when timing out %s', async (_, script) => {
    const kill = vi.spyOn(process, 'kill');
    const record = await runJob(makeJob(['/bin/sh', '-c', script], 200), 'scheduled');
    const signals = kill.mock.calls.filter(([pid]) => pid < 0).map(([, signal]) => signal);
    expect(signals).toEqual(['SIGTERM', 'SIGKILL']);
    expect(record).toMatchObject({ exitCode: 124, timedOut: true });
    expect(record.durationMs).toBeLessThan(4000);
    expect(await logs(name, 10)).not.toContain('survivor');
  });

  it('logs a cleanup error without overwriting the timeout exit code', async () => {
    const kill = process.kill;
    vi.spyOn(process, 'kill').mockImplementation((pid, signal) => {
      if (pid < 0 && signal === 'SIGKILL') {
        throw Object.assign(new Error('kill EPERM'), { code: 'EPERM' });
      }
      return kill(pid, signal);
    });
    const record = await runJob(makeJob(['/bin/sleep', '5'], 100), 'manual');
    expect(record).toMatchObject({ exitCode: 124, timedOut: true });
    expect(await history(name, 1)).toEqual([record]);
    expect(await logs(name, 10)).toContain('kill EPERM');
  });

  it('preserves the head and tail of noisy output and rotates past the cap', async () => {
    const dir = jobDir(name);
    await mkdir(dir, { recursive: true });
    const file = join(dir, 'output.log');
    await writeFile(file, 'x'.repeat(5 * 1024 * 1024) + '\nprior\n');
    const job = makeJob(['node', '-e', 'console.log("head" + "x".repeat(100000) + "tail")']);
    await runJob(job, 'manual');
    const current = await readFile(file, 'utf8');
    expect(current.length).toBeLessThan(66000);
    expect(current).toContain('head');
    expect(current).toContain('omitted');
    expect(await logs(name, 1)).toMatch(/tail$/);
    expect(await logs(name, 5)).toMatch(/^prior\n/);
  });

  it('discards the oldest entries beyond 500 records', async () => {
    await mkdir(jobDir(name), { recursive: true });
    const saved = Array.from({ length: 500 }, (_, index) => ({ durationMs: index }));
    await writeFile(join(jobDir(name), 'history.json'), JSON.stringify(saved));
    const recent = await runJob(makeJob(['/bin/sh', '-c', ':']), 'scheduled');
    expect(await history(name, 600)).toEqual([recent, ...saved.slice(0, 499)]);
  });
});

it('recovers a stale PID lock and cleans up after a failure', async () => {
  const path = join(home, 'test.lock');
  await mkdir(path);
  await writeFile(join(path, '2147483647'), '');
  await expect(
    withLock(path, async () => {
      throw new Error('interrupted');
    }),
  ).rejects.toThrow('interrupted');
  expect(await withLock(path, async () => 1)).toBe(1);
});
