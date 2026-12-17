import { execFile, spawn } from 'node:child_process';
import { constants } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import type { Job } from './job.js';
import { withLock } from './lock.js';
import { jobDir } from './paths.js';
import { captureOutput, saveRun } from './runner/output.js';

export { history, logs } from './runner/output.js';

export interface RunRecord {
  trigger: 'manual' | 'scheduled';
  startedAt: string;
  durationMs: number;
  exitCode: number;
  timedOut: boolean;
}

async function notify(name: string, code: number) {
  const message = `Job ${name} failed (exit ${code})`;
  const script =
    'on run argv\n display notification (item 1 of argv) with title "tickctl"\nend run';
  const [program, ...args] =
    process.platform === 'darwin'
      ? ['/usr/bin/osascript', '-e', script, message]
      : ['notify-send', 'tickctl', message];
  // Notifications can be unavailable in a headless session. Preserve the command's result.
  await promisify(execFile)(program, args, { timeout: 3000 }).catch(() => {});
}

async function execute(job: Job) {
  const output = captureOutput();
  const [program, ...args] = job.command;
  let timedOut = false;
  let exitCode: number | undefined;

  try {
    const child = spawn(program, args, {
      cwd: job.cwd,
      env: { ...process.env, PATH: job.path },
      stdio: ['ignore', 'pipe', 'pipe'],
      detached: true, // A separate POSIX process group lets the timeout stop descendants too.
    });

    child.stdout.on('data', output.write);
    child.stderr.on('data', output.write);
    const result = new Promise<number>((resolve, reject) => {
      child.once('error', reject);
      child.once('close', (code, signal) =>
        resolve(signal ? 128 + constants.signals[signal] : (code ?? 1)),
      );
    });

    function signalGroup(signal: NodeJS.Signals) {
      if (!child.pid) return;
      try {
        process.kill(-child.pid, signal);
      } catch (error) {
        const failure = error as NodeJS.ErrnoException;
        if (failure.code !== 'ESRCH') output.write(Buffer.from(failure.message + '\n'));
      }
    }

    let escalation: NodeJS.Timeout | undefined;
    function killDescendants() {
      signalGroup('SIGKILL');
    }

    function stop(signal: 'SIGTERM' | 'SIGINT', timeout = false) {
      if (!child.pid || exitCode !== undefined) return;
      timedOut = timeout;
      exitCode = timeout ? 124 : 128 + constants.signals[signal];
      signalGroup(signal);
      escalation = setTimeout(() => {
        escalation = undefined;
        // Reap the shell first so it cannot advance when its foreground command dies.
        if (child.kill('SIGKILL')) child.once('exit', killDescendants);
        else killDescendants();
      }, 500);
    }

    const interrupt = () => stop('SIGINT');
    const terminate = () => stop('SIGTERM');
    process.on('SIGINT', interrupt);
    process.on('SIGTERM', terminate);
    const deadline = job.timeoutMs
      ? setTimeout(() => stop('SIGTERM', true), job.timeoutMs)
      : undefined;
    try {
      const code = await result;
      exitCode ??= code;
    } finally {
      clearTimeout(deadline);
      clearTimeout(escalation);
      process.off('SIGINT', interrupt);
      process.off('SIGTERM', terminate);
      // The leader may have closed its pipes before the grace period expired.
      if (escalation) killDescendants();
    }
  } catch (error) {
    const failure = error as NodeJS.ErrnoException;
    output.write(Buffer.from(failure.message));
    exitCode ??= failure.code === 'ENOENT' ? 127 : 126;
  }
  return { exitCode, timedOut, output: output.text() };
}

export async function runJob(job: Job, trigger: RunRecord['trigger']): Promise<RunRecord> {
  return withLock(join(jobDir(job.name), 'run.lock'), async () => {
    const startedAt = new Date().toISOString();
    const start = performance.now();
    const { exitCode, timedOut, output } = await execute(job);
    const durationMs = Math.round(performance.now() - start);
    const record = { trigger, startedAt, durationMs, exitCode, timedOut };
    await saveRun(job.name, record, output);
    if (job.notify && exitCode !== 0) await notify(job.name, exitCode);
    return record;
  });
}
