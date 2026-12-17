import { describe, expect, it } from 'vitest';
import plist from 'plist';
import type { Job } from '../../../job.js';
import { preview } from '../../../backends/launchd/plist.js';

const job: Job = {
  name: 'example',
  command: ['/not/in/the/plist', 'args'],
  schedule: '5m',
  cwd: '/tmp',
  paused: false,
  timeoutMs: 0,
  notify: false,
  path: '/bin',
};
const argv = ['/opt/a & b/node', '/my directory/tickctl.js', '_run', job.name];

describe('LaunchAgent preview', () => {
  it('passes the runner exact arguments and schedules it without starting on load', () => {
    expect(plist.parse(preview(job, argv))).toEqual({
      Label: 'local.tickctl.example',
      ProgramArguments: argv,
      StartInterval: 300,
    });
  });

  it('uses local calendar time for a daily schedule including midnight', () => {
    const xml = preview({ ...job, schedule: '00:00' }, argv);
    expect(plist.parse(xml)).toEqual({
      Label: 'local.tickctl.example',
      ProgramArguments: argv,
      StartCalendarInterval: { Hour: 0, Minute: 0 },
    });
  });

  it('lowers the launchd throttle for short intervals', () => {
    const xml = preview({ ...job, schedule: '5s' }, argv);
    expect(plist.parse(xml)).toMatchObject({ StartInterval: 5, ThrottleInterval: 5 });
  });

  it('combines optional native triggers with the runner and scheduled interval', () => {
    const watchPaths = ['/opt/A & B', '/var/tmp/watched'];
    const xml = preview({ ...job, watchPaths, keepAlive: true, runAtLoad: true }, argv);
    expect(plist.parse(xml)).toEqual({
      Label: 'local.tickctl.example',
      ProgramArguments: argv,
      StartInterval: 300,
      KeepAlive: true,
      RunAtLoad: true,
      WatchPaths: watchPaths,
    });
  });

  it('omits inactive native options', () => {
    const disabled = { ...job, watchPaths: [], keepAlive: false, runAtLoad: false };
    expect(preview(disabled, argv)).toEqual(preview(job, argv));
  });

  it('rejects raw cron expressions instead of registering a job that never runs', () => {
    expect(() => preview({ ...job, schedule: '*/5 * * * *' }, argv)).toThrow(/cron/i);
  });
});
