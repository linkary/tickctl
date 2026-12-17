import { readdir, readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Scheduler } from './backends/interface.js';
import { checkCommand, parseJob, validateName } from './job.js';
import type { Job } from './job.js';
import { withLock } from './lock.js';
import { atomicWrite, configDir } from './paths.js';

const configFile = (name: string) => join(configDir(), validateName(name) + '.json');
const runnerArgs = (name: string) => [
  process.execPath,
  fileURLToPath(new URL('./index.js', import.meta.url)),
  '_run',
  name,
];

function missing(error: unknown) {
  if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
}

async function findJob(name: string): Promise<Job | undefined> {
  const raw = await readFile(configFile(name), 'utf8').catch(missing);
  if (raw === undefined) return;
  const job = parseJob(JSON.parse(raw));
  if (job.name !== name) throw new Error('Job name does not match its file: ' + name);
  return job;
}

export async function getJob(name: string): Promise<Job> {
  const job = await findJob(name);
  if (!job) throw new Error('Unknown job: ' + name);
  return job;
}

export async function listJobs() {
  const entries = (await readdir(configDir()).catch(missing)) ?? [];
  const files = entries.filter((file) => file.endsWith('.json')).sort();
  return Promise.all(
    files.map(async (file) => {
      const name = file.slice(0, -5);
      try {
        return await getJob(name);
      } catch (error) {
        return { name, error: String(error) };
      }
    }),
  );
}

async function persist(name: string, job?: Job) {
  const file = configFile(name);
  if (job) await atomicWrite(file, JSON.stringify(job, null, 2) + '\n');
  else await rm(file, { force: true });
}

export type Change =
  | {
      action: 'set';
      name: string;
      schedule: string;
      command?: string[];
      cwd?: string;
      timeoutMs?: number;
      notify?: boolean;
      watchPaths?: string[];
      keepAlive?: boolean;
      runAtLoad?: boolean;
    }
  | { action: 'pause' | 'resume' | 'rm'; name: string };

function derive(change: Change, prior?: Job): Job | undefined {
  const { name, action } = change;
  if (action === 'set') {
    if (!prior && !change.command) throw new Error('A new job needs -- COMMAND [ARGS...].');
    return parseJob({
      name,
      schedule: change.schedule,
      command: change.command ?? prior?.command,
      path: (!change.command && prior?.path) || process.env.PATH || '/usr/bin:/bin',
      cwd: change.cwd ?? prior?.cwd ?? process.cwd(),
      timeoutMs: change.timeoutMs ?? prior?.timeoutMs ?? 0,
      paused: prior?.paused ?? false,
      notify: change.notify ?? prior?.notify ?? false,
      watchPaths: change.watchPaths ?? prior?.watchPaths,
      keepAlive: change.keepAlive ?? prior?.keepAlive,
      runAtLoad: change.runAtLoad ?? prior?.runAtLoad,
    });
  }
  if (!prior) throw new Error('Unknown job: ' + name);
  if (action === 'rm') return;
  return { ...prior, paused: action === 'pause' };
}

export async function changeJob(backend: Scheduler, change: Change, dryRun: boolean) {
  const { name, action } = change;
  const argv = runnerArgs(name);
  const sync = (job?: Job) =>
    job && !job.paused ? backend.apply(job, argv) : backend.remove(name);

  async function commit() {
    const prior = await findJob(name);
    const job = derive(change, prior);
    const trigger = job && backend.preview(job, argv);
    if (job && action !== 'pause') await checkCommand(job);
    const result = { action, name, job, dryRun, platform: backend.platform };
    if (dryRun) return { ...result, trigger: job && !job.paused ? trigger : null };

    // Store the definition before registering. launchd may run the command on load.
    // On removal unregister first, keeping a usable definition if that fails.
    if (job) await persist(name, job);
    try {
      await sync(job);
      if (!job) await persist(name);
    } catch (error) {
      try {
        await persist(name, prior);
        await sync(prior);
      } catch (rollback) {
        throw new Error(
          String(error) + '. Recovery also failed: ' + String(rollback) + '. Run tickctl doctor.',
        );
      }
      throw error;
    }
    return result;
  }

  return dryRun ? commit() : withLock(join(configDir(), 'write.lock'), commit);
}
