import type { Scheduler } from './interface.js';

export async function createBackend(): Promise<Scheduler> {
  switch (process.platform) {
    case 'darwin':
      return (await import('./launchd/backend.js')).launchd;
    case 'linux':
      return (await import('./cron/backend.js')).cron;
    default:
      throw new Error('tickctl requires macOS or Linux.');
  }
}
