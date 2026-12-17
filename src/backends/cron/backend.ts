import type { Job } from '../../job.js';
import type { Scheduler } from '../interface.js';
import { active, entry, replace } from './crontab.js';
import { cronExpression } from './schedule.js';

function preview(job: Job, argv: string[]): string {
  if (job.watchPaths?.length || job.keepAlive || job.runAtLoad) {
    throw new Error('File watches, keep-alive and run-at-load require macOS launchd.');
  }
  return entry(job.name, cronExpression(job), argv);
}

export const cron: Scheduler = {
  platform: 'cron',
  preview,
  active,
  apply: async (job, argv) => replace(job.name, preview(job, argv)),
  remove: (name) => replace(name),
};
