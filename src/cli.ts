import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { ZodError } from 'zod';
import { completion, help, parseCli } from './args.js';
import { createBackend } from './backends/platform.js';
import type { Scheduler } from './backends/interface.js';
import { checkCommand } from './job.js';
import type { Job } from './job.js';
import { history, logs, runJob } from './runner.js';
import { changeJob, getJob, listJobs } from './store.js';

function message(error: unknown): string {
  if (error instanceof ZodError) {
    return error.issues.map((issue) => [...issue.path, issue.message].join(' ')).join(', ');
  }
  return error instanceof Error ? error.message : String(error);
}

async function inspect(job: Job, active: Set<string>) {
  const registered = active.has(job.name);
  const status = registered === job.paused ? 'mismatch' : job.paused ? 'paused' : 'active';
  const [last] = await history(job.name, 1);
  return { name: job.name, schedule: job.schedule, status, registered, last: last ?? null };
}

async function diagnose(backend: Scheduler) {
  const jobs = await listJobs();
  const active = await backend.active();
  const issues: string[] = [];
  for (const job of jobs) {
    if ('error' in job) {
      active.delete(job.name);
      issues.push(job.name + ': ' + job.error);
      continue;
    }
    if (active.has(job.name) === job.paused) {
      issues.push(
        job.name + (job.paused ? ' is paused but registered' : ' is missing its trigger'),
      );
    }
    active.delete(job.name);
    try {
      await checkCommand(job);
      const recent = await history(job.name, 500);
      const lastScheduled = recent.find((run) => run.trigger === 'scheduled');
      const failed = recent[0]?.exitCode ? recent[0] : lastScheduled;
      if (failed?.exitCode)
        issues.push(job.name + ' last ' + failed.trigger + ' run exited with ' + failed.exitCode);
    } catch (error) {
      issues.push(job.name + ': ' + message(error));
    }
  }
  for (const name of active) issues.push(name + ' has a trigger but no definition');
  return { platform: backend.platform, jobs: jobs.length, ok: !issues.length, issues };
}

export async function main(argv: string[], loadBackend = createBackend): Promise<number> {
  const split = argv.indexOf('--');
  const args = split === -1 ? argv : argv.slice(0, split);
  const json = args.includes('--json');
  function print(data: unknown, text?: string) {
    console.log(json ? JSON.stringify(data) : (text ?? JSON.stringify(data, null, 2)));
    return 0;
  }

  try {
    if (split === argv.length - 1 && split !== -1) throw new Error('Missing command after --.');
    const parsed = parseCli(args, split === -1 ? [] : argv.slice(split + 1));
    const { action, target: name, change, dryRun, limit } = parsed;
    switch (action) {
      case 'help':
        return print({ help }, help);
      case 'version': {
        const pkg = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'));
        return print({ name: pkg.name, version: pkg.version }, pkg.name + ' ' + pkg.version);
      }
      case 'completion': {
        const script = completion(name);
        return print({ script }, script);
      }
      case 'skill': {
        const path = fileURLToPath(new URL('../skills/tickctl', import.meta.url));
        return print({ path }, path);
      }
      case 'logs': {
        const output = await logs(name, limit);
        return print({ name, output }, output);
      }
      case 'history': {
        const recent = await history(name, limit);
        return print(
          recent,
          recent
            .map((r) =>
              [
                r.startedAt,
                r.trigger,
                'exit=' + r.exitCode,
                r.durationMs + 'ms',
                r.timedOut ? 'timeout' : '',
              ]
                .join(' ')
                .trimEnd(),
            )
            .join('\n') || 'No runs.',
        );
      }
      case 'run':
      case '_run': {
        const job = await getJob(name);
        const scheduled = action === '_run';
        if (scheduled && job.paused) return 0;
        if (dryRun) {
          await checkCommand(job);
          return print({ action, dryRun, job });
        }
        const record = await runJob(job, scheduled ? 'scheduled' : 'manual');
        if (!scheduled) {
          print(
            { name, ...record },
            name + ' exit=' + record.exitCode + ' ' + record.durationMs + 'ms',
          );
        }
        return record.exitCode;
      }
    }
    const backend = await loadBackend();
    if (change) {
      const result = await changeJob(backend, change, dryRun);
      return print(
        result,
        dryRun
          ? undefined
          : [
              action,
              name,
              result.job?.schedule,
              result.job && (result.job.paused ? 'paused' : 'active'),
            ]
              .filter(Boolean)
              .join(' '),
      );
    }
    if (action === 'doctor') {
      const result = await diagnose(backend);
      print(
        result,
        [
          result.platform +
            ' · ' +
            result.jobs +
            ' job(s) · ' +
            (result.ok ? 'OK' : 'needs attention'),
          ...result.issues,
        ].join('\n'),
      );
      return result.ok ? 0 : 1;
    }
    if (action === 'get') {
      const job = await getJob(name);
      return print({ ...job, ...(await inspect(job, await backend.active())) });
    }
    const [jobs, active] = await Promise.all([listJobs(), backend.active()]);
    const rows = await Promise.all(
      jobs.map(async (job) => {
        try {
          if ('error' in job) throw new Error(job.error);
          return await inspect(job, active);
        } catch (error) {
          return {
            name: job.name,
            schedule: '-',
            status: 'error',
            last: null,
            error: message(error),
          };
        }
      }),
    );
    return print(
      rows,
      rows.length
        ? [
            'NAME\tSCHEDULE\tSTATE\tLAST EXIT',
            ...rows.map((row) =>
              [row.name, row.schedule, row.status, row.last?.exitCode ?? '-'].join('\t'),
            ),
          ].join('\n')
        : 'No jobs.',
    );
  } catch (error) {
    const detail = message(error);
    console.error(json ? JSON.stringify({ error: detail }) : 'tickctl: ' + detail);
    return 1;
  }
}
