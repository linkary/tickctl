import type { Job } from '../job.js';

/** OS adapters install triggers only. Job definitions live in the shared store. */
export interface Scheduler {
  platform: 'launchd' | 'cron';
  preview(job: Job, argv: string[]): string;
  apply(job: Job, argv: string[]): Promise<void>;
  remove(name: string): Promise<void>;
  active(): Promise<Set<string>>;
}
