// Opt-in release test: node scripts/test-native.mjs [path/to/tickctl]
// Run under a test account. This registers a real, temporary echo job for up to 80 seconds.
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { rm } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { promisify } from 'node:util';

const exec = promisify(execFile);
const binary = process.argv[2] ?? 'tickctl';
const name = 'smoke-' + randomUUID();
const mac = process.platform === 'darwin';
const interval = mac ? '3s' : '1m';
const options = { timeout: 30000 };

async function cli(...args) {
  const { stdout } = await exec(binary, ['--json', ...args], options);
  return JSON.parse(stdout);
}

async function checkRemoved() {
  assert.equal(
    (await cli('list')).some((job) => job.name === name),
    false,
  );
  if (mac) {
    const { stdout } = await exec('launchctl', ['list'], options);
    assert(!stdout.includes('local.tickctl.' + name));
  } else {
    const active = await cli('doctor').catch((error) => {
      if (error.stdout) return JSON.parse(error.stdout);
      throw error;
    });
    assert(!active.issues.some((issue) => issue.startsWith(name)));
  }
}

async function waitForRun() {
  const end = Date.now() + (mac ? 25000 : 80000);
  while (Date.now() < end) {
    await wait(1000);
    const [latest] = await cli('history', name);
    if (latest) return latest;
  }
  assert.fail('No scheduled run observed for ' + name);
}

assert.equal((await cli('--version')).name, 'tickctl');
const args = [
  'set',
  name,
  interval,
  '--timeout',
  '5s',
  '--',
  '/bin/echo',
  'tickctl sample',
  '--json',
];
assert((await cli('--dry-run', ...args)).trigger);
await checkRemoved();
console.log('Testing', name);
await cli(...args);
try {
  assert.equal((await cli('get', name)).status, 'active');
  const latest = await waitForRun();
  assert.equal(latest.trigger, 'scheduled');
  assert.equal(latest.exitCode, 0);
  assert((await cli('logs', name)).output.includes('tickctl sample --json'));
  console.log('Scheduled run passed', latest.startedAt);

  await cli('set', name, '12m');
  assert.equal((await cli('get', name)).schedule, '12m');
  await cli('pause', name);
  await cli('set', name, '09:35');
  const paused = await cli('get', name);
  assert.equal(paused.registered, false);
  assert.equal(paused.paused, true);
  assert.equal(paused.schedule, '09:35');

  const manual = await cli('run', name);
  assert.equal(manual.trigger, 'manual');
  assert.equal(manual.exitCode, 0);
  await cli('resume', name);
  assert.equal((await cli('get', name)).status, 'active');
} finally {
  await cli('rm', name);
  await checkRemoved();
  await rm(join(homedir(), '.local', 'state', 'tickctl', name), { recursive: true, force: true });
  console.log('Removed temporary job and output');
}
