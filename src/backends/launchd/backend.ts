import { unlink } from 'node:fs/promises';
import { atomicWrite } from '../../paths.js';
import type { Scheduler } from '../interface.js';
import { bootout, bootstrap, loadedNames, prefix } from './launchctl.js';
import { preview, readAgent } from './plist.js';

async function syncAgent(name: string, next?: string) {
  const { file, xml, managed } = await readAgent(name);
  if (xml === undefined && next === undefined) return;
  if (xml !== undefined && !managed) {
    throw new Error(`Refusing to change an unmanaged LaunchAgent at ${file}`);
  }

  const loaded = (await loadedNames()).has(name);
  if (loaded && !managed) {
    throw new Error(`Another service already uses ${prefix}${name}`);
  }
  // The runner reads the job at each invocation. Command-only edits need no reload.
  if (loaded && next === xml) return;
  if (loaded) await bootout(name);
  if (next === undefined) {
    // Keeping the plist after bootout would enable a paused job at the next login.
    await unlink(file);
  } else {
    if (next !== xml) await atomicWrite(file, next);
    await bootstrap(file);
  }
}

export const launchd: Scheduler = {
  platform: 'launchd',
  preview,
  apply: (job, argv) => syncAgent(job.name, preview(job, argv)),
  remove: (name) => syncAgent(name),
  async active() {
    const names = new Set<string>();
    for (const name of await loadedNames()) {
      if ((await readAgent(name)).managed) names.add(name);
    }
    return names;
  },
};
