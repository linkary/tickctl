import { mkdir, mkdtemp, readdir, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { Scheduler } from '../backends/interface.js';
import type { Job } from '../job.js';
import { configDir } from '../paths.js';
import { changeJob, getJob, listJobs } from '../store.js';
import type { Change } from '../store.js';

const name = 'sample';
const command = [process.execPath, '--version'];
const create = { action: 'set', name, schedule: '5m', command, timeoutMs: 1500 } satisfies Change;
const update = { action: 'set', name, schedule: '10m' } satisfies Change;

// Fail after changing the installed trigger, so a failed operation requires real recovery.
class FakeScheduler implements Scheduler {
  readonly platform = 'cron';
  readonly installed = new Map<string, string>();
  failNext = false;

  preview(job: Job, argv: string[]) {
    return [job.schedule, ...argv].join(' ');
  }

  apply = vi.fn(async (job: Job, argv: string[]) => {
    expect(await getJob(job.name)).toEqual(job);
    this.installed.set(job.name, this.preview(job, argv));
    this.maybeFail();
  });

  remove = vi.fn(async (label: string) => {
    this.installed.delete(label);
    this.maybeFail();
  });

  async active() {
    return new Set(this.installed.keys());
  }

  private maybeFail() {
    if (!this.failNext) return;
    this.failNext = false;
    throw new Error('scheduler failed');
  }
}

let home: string;
let scheduler: FakeScheduler;
const commit = (change: Change) => changeJob(scheduler, change, false);

beforeEach(async () => {
  await mkdir('/tmp/tickctl/data', { recursive: true });
  home = await mkdtemp('/tmp/tickctl/data/store-');
  vi.stubEnv('HOME', home);
  expect(configDir().startsWith(home + '/')).toBe(true);
  scheduler = new FakeScheduler();
});

afterEach(async () => {
  vi.unstubAllEnvs();
  await rm(home, { recursive: true, force: true });
});

it('previews creation without writing files or applying any trigger', async () => {
  const result = await changeJob(scheduler, create, true);
  expect(result).toMatchObject({
    dryRun: true,
    trigger: expect.stringMatching(/^5m .* _run sample$/),
  });
  expect(await readdir(home)).toEqual([]);
  expect(scheduler.apply).not.toHaveBeenCalled();
  expect(scheduler.remove).not.toHaveBeenCalled();
});

it('replaces an enabled interval and keeps the saved arguments and options', async () => {
  await commit(create);
  const previous = await getJob(name);
  expect(scheduler.installed.get(name)).toMatch(/^5m /);
  await commit(update);
  expect(await listJobs()).toEqual([{ ...previous, schedule: '10m' }]);
  expect(scheduler.installed.get(name)).toMatch(/^10m /);
  expect(scheduler.apply.mock.calls[1][1]).toEqual([
    process.execPath,
    expect.stringMatching(/\/index\.js$/),
    '_run',
    name,
  ]);
});

it('persists edits while paused, resumes the new schedule, then removes it', async () => {
  await commit(create);
  await commit({ name, action: 'pause' });
  await commit(update);
  expect(await getJob(name)).toMatchObject({ paused: true, schedule: '10m', command });
  expect(scheduler.apply).toHaveBeenCalledTimes(1);
  expect(await scheduler.active()).toEqual(new Set());
  await commit({ name, action: 'resume' });
  expect((await getJob(name)).paused).toBe(false);
  expect(scheduler.installed.get(name)).toMatch(/^10m /);
  await commit({ name, action: 'rm' });
  expect(await listJobs()).toEqual([]);
  expect(await scheduler.active()).toEqual(new Set());
});

it('leaves a live job untouched when previewing changes or removal', async () => {
  await commit(create);
  const prior = await getJob(name);
  await changeJob(scheduler, update, true);
  await changeJob(scheduler, { name, action: 'rm' }, true);
  expect(await getJob(name)).toEqual(prior);
  expect(scheduler.apply).toHaveBeenCalledTimes(1);
  expect(scheduler.remove).not.toHaveBeenCalled();
});

it('cleans up both the definition and partial trigger if creation fails', async () => {
  scheduler.failNext = true;
  await expect(commit(create)).rejects.toThrow('scheduler failed');
  expect(await listJobs()).toEqual([]);
  expect(await scheduler.active()).toEqual(new Set());
  await commit(create);
  expect(await scheduler.active()).toEqual(new Set([name]));
});

it.each([update, { action: 'rm', name } as const])(
  'restores both the definition and trigger when $action fails',
  async (change) => {
    await commit(create);
    const prior = await getJob(name);
    const trigger = scheduler.installed.get(name);
    scheduler.failNext = true;
    await expect(commit(change)).rejects.toThrow('scheduler failed');
    expect(await getJob(name)).toEqual(prior);
    expect(scheduler.installed.get(name)).toEqual(trigger);
  },
);

it('rejects missing executables before writing any replacement', async () => {
  await commit(create);
  const prior = await getJob(name);
  await expect(commit({ ...update, command: [join(home, 'missing')] })).rejects.toThrow(
    /executable/i,
  );
  expect(await getJob(name)).toEqual(prior);
  expect(scheduler.apply).toHaveBeenCalledTimes(1);
});
