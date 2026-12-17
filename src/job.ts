import { access, constants, stat } from 'node:fs/promises';
import { isAbsolute, resolve } from 'node:path';
import { z } from 'zod';

const nameSchema = z
  .string()
  .regex(
    /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/,
    'Use 1–100 letters, digits, dots, underscores or hyphens, starting with a letter or digit.',
  );
const arg = z.string().refine((value) => !value.includes('\0'), 'NUL is not allowed.');
const jobSchema = z
  .object({
    name: nameSchema,
    schedule: z.string(),
    command: z
      .array(arg)
      .min(1)
      .refine((args) => Boolean(args[0]), 'Command cannot be empty.'),
    cwd: arg.refine(isAbsolute, 'Expected an absolute working directory.'),
    timeoutMs: z.number().int().min(0).max(2147483647),
    paused: z.boolean(),
    notify: z.boolean(),
    path: arg,
    watchPaths: z.array(arg.refine(isAbsolute)).optional(),
    keepAlive: z.boolean().optional(),
    runAtLoad: z.boolean().optional(),
  })
  .strict();

export type Job = z.infer<typeof jobSchema>;

export const validateName = (name: string) => nameSchema.parse(name);

const units = { s: 1, m: 60, h: 3600, d: 86400 };

export function duration(value: string): number {
  const match = /^([1-9]\d*)([smhd])$/.exec(value);
  if (match) {
    const seconds = Number(match[1]) * units[match[2] as keyof typeof units];
    if (seconds <= 2147483647) return seconds;
  }
  throw new Error('Invalid duration. Use a positive integer with s, m, h or d, such as 5m.');
}

export function scheduleOf({ schedule }: Pick<Job, 'schedule'>) {
  const daily = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(schedule);
  if (daily) return { kind: 'daily', hour: Number(daily[1]), minute: Number(daily[2]) } as const;
  if (/^[\d*,/ -]+$/.test(schedule) && schedule.trim().split(/ +/).length === 5) {
    return { kind: 'cron', expression: schedule.trim().replace(/ +/g, ' ') } as const;
  }
  return { kind: 'interval', seconds: duration(schedule) } as const;
}

export function parseJob(value: unknown): Job {
  const job = jobSchema.parse(value);
  scheduleOf(job);
  return job;
}

/** Match spawn's argv + PATH lookup without sourcing an interactive shell. */
export async function checkCommand(job: Job): Promise<void> {
  if (!(await stat(job.cwd)).isDirectory())
    throw new Error('Invalid working directory: ' + job.cwd);
  await access(job.cwd, constants.X_OK);
  const [program] = job.command;
  const directories = program.includes('/') ? [''] : job.path.split(':');
  for (const dir of directories) {
    const file = resolve(job.cwd, dir, program);
    try {
      await access(file, constants.X_OK);
      if ((await stat(file)).isFile()) return;
    } catch (error) {
      if (!['ENOENT', 'ENOTDIR', 'EACCES'].includes((error as NodeJS.ErrnoException).code!))
        throw error;
    }
  }
  throw new Error(
    'Executable not found or not executable: ' + program + '. Use a script or binary.',
  );
}
