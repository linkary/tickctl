import { readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import plist from 'plist';
import type { PlistObject } from 'plist';
import { scheduleOf } from '../../job.js';
import type { Job } from '../../job.js';
import { prefix } from './launchctl.js';

const marker = '<!-- Managed by tickctl -->';

export function agentPath(name: string) {
  return join(homedir(), 'Library', 'LaunchAgents', `${prefix}${name}.plist`);
}

export function preview(job: Job, argv: string[]) {
  const schedule = scheduleOf(job);
  if (schedule.kind === 'cron') {
    throw new Error('Raw cron expressions require Linux. Use an interval or HH:MM on macOS.');
  }
  const trigger: PlistObject =
    schedule.kind === 'daily'
      ? { StartCalendarInterval: { Hour: schedule.hour, Minute: schedule.minute } }
      : {
          StartInterval: schedule.seconds,
          // launchd otherwise throttles starts to one per ten seconds.
          ...(schedule.seconds < 10 && !job.keepAlive
            ? { ThrottleInterval: schedule.seconds }
            : {}),
        };
  const xml = plist.build({
    Label: prefix + job.name,
    ProgramArguments: argv,
    ...trigger,
    ...(job.watchPaths?.length && { WatchPaths: job.watchPaths }),
    ...(job.keepAlive && { KeepAlive: true }),
    ...(job.runAtLoad && { RunAtLoad: true }),
  });
  return xml.replace('<plist ', `${marker}\n<plist `);
}

export async function readAgent(name: string) {
  const file = agentPath(name);
  const xml = await readFile(file, 'utf8').catch((error: NodeJS.ErrnoException) => {
    if (error.code !== 'ENOENT') throw error;
    return undefined;
  });
  const agent = xml?.includes(marker) && plist.parse(xml);
  const managed = typeof agent === 'object' && 'Label' in agent && agent.Label === prefix + name;
  return { file, xml, managed };
}
