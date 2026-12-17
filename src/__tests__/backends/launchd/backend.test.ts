import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { launchd } from '../../../backends/launchd/backend.js';
import { agentPath } from '../../../backends/launchd/plist.js';
import type { Job } from '../../../job.js';

const job: Job = {
  name: 'example',
  command: ['/bin/true'],
  schedule: '5m',
  cwd: '/tmp',
  paused: false,
  timeoutMs: 0,
  notify: false,
  path: '/bin',
};
const argv = ['/bin/node', '/path to/tickctl.js', '_run', job.name];
const label = 'local.tickctl.example';
const domain = `gui/${process.getuid!()}`;

let home: string;
let file: string;
const calls = () => readFile(join(home, 'calls'), 'utf8');

// A private PATH contains only this shell stub. All state, including the plist,
// stays inside the fake home, even on hosts with a real launchd session.
beforeEach(async () => {
  await mkdir('/tmp/tickctl', { recursive: true });
  home = await mkdtemp('/tmp/tickctl/launchd test-');
  vi.stubEnv('HOME', home);
  vi.stubEnv('PATH', home);
  file = join(home, 'Library', 'LaunchAgents', label + '.plist');
  expect(agentPath(job.name)).toBe(file);
  await writeFile(
    join(home, 'launchctl'),
    `#!/bin/sh
if [ "$1" = "$TICKCTL_TEST_FAIL" ]; then echo "refused $1" >&2; exit 5; fi
case "$1" in
  list)
    printf 'PID\\tStatus\\tLabel\\n7\\t0\\tother.app\\n'
    if [ -s "$HOME/active" ]; then printf '%s\\n' '-  -9  ${label}'; fi ;;
  bootstrap)
    [ "$#" -eq 3 ] && [ -f "$3" ] || exit 2
    echo yes > "$HOME/active" ;;
  bootout)
    [ "$#" -eq 2 ] || exit 2
    : > "$HOME/active" ;;
  *) exit 3 ;;
esac
echo "$*" >> "$HOME/calls"
`,
    { mode: 0o700 },
  );
});

afterEach(async () => {
  vi.unstubAllEnvs();
  await rm(home, { force: true, recursive: true });
});

describe('launchd', () => {
  it('registers and lists its own job, only reloading when the schedule changes', async () => {
    await launchd.apply(job, argv);
    expect(await launchd.active()).toEqual(new Set([job.name]));
    await launchd.apply({ ...job, command: ['/bin/false'] }, argv);
    await launchd.apply({ ...job, schedule: '10m' }, argv);
    const changes = (await calls()).split('\n').filter((line) => /^(bootstrap|bootout)/.test(line));
    expect(changes).toEqual([
      `bootstrap ${domain} ${file}`,
      `bootout ${domain}/${label}`,
      `bootstrap ${domain} ${file}`,
    ]);
    expect(await readFile(file, 'utf8')).toContain('<integer>600</integer>');
  });

  it('removes the registration and plist on pause so login cannot reload it', async () => {
    await launchd.apply(job, argv);
    await launchd.remove(job.name);
    await launchd.remove(job.name);
    await expect(readFile(file)).rejects.toMatchObject({ code: 'ENOENT' });
    expect(await launchd.active()).toEqual(new Set());
  });

  it('re-registers a missing service when its file is unchanged', async () => {
    await launchd.apply(job, argv);
    await writeFile(join(home, 'active'), '');
    expect(await launchd.active()).toEqual(new Set());
    await launchd.apply(job, argv);
    expect(await launchd.active()).toEqual(new Set([job.name]));
  });

  it('does not take over a matching service label without a managed file', async () => {
    await writeFile(join(home, 'active'), 'yes');
    await expect(launchd.apply(job, argv)).rejects.toThrow(/already uses/);
    await launchd.remove(job.name);
    expect(await calls()).not.toMatch(/bootout|bootstrap/);
  });

  it('does not update, list or remove foreign plists, including a mismatched label', async () => {
    await launchd.apply(job, argv);
    for (const foreign of ['user file', launchd.preview({ ...job, name: 'other' }, argv)]) {
      await writeFile(file, foreign);
      await expect(launchd.apply(job, argv)).rejects.toThrow(/unmanaged/);
      await expect(launchd.remove(job.name)).rejects.toThrow(/unmanaged/);
      expect(await readFile(file, 'utf8')).toBe(foreign);
      expect(await launchd.active()).toEqual(new Set());
    }
    expect(await calls()).not.toContain('bootout');
  });

  it('propagates bootout failure without unlinking the active plist', async () => {
    await launchd.apply(job, argv);
    vi.stubEnv('TICKCTL_TEST_FAIL', 'bootout');
    await expect(launchd.remove(job.name)).rejects.toThrow(/refused bootout/);
    expect(await readFile(file, 'utf8')).toBe(launchd.preview(job, argv));
  });

  it('distinguishes an inaccessible scheduler from an empty scheduler', async () => {
    vi.stubEnv('TICKCTL_TEST_FAIL', 'list');
    await expect(launchd.active()).rejects.toThrow(/refused list/);
    await expect(launchd.apply(job, argv)).rejects.toThrow(/refused list/);
    await expect(readFile(file)).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('supports restoring the previous job after a failed bootstrap', async () => {
    await launchd.apply(job, argv);
    vi.stubEnv('TICKCTL_TEST_FAIL', 'bootstrap');
    const update = launchd.apply({ ...job, schedule: '10m' }, argv);
    await expect(update).rejects.toThrow(/refused bootstrap/);
    vi.stubEnv('TICKCTL_TEST_FAIL', '');
    await launchd.apply(job, argv);
    expect(await readFile(file, 'utf8')).toBe(launchd.preview(job, argv));
    expect(await launchd.active()).toEqual(new Set([job.name]));
  });
});
