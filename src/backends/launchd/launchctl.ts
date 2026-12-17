import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const exec = promisify(execFile);

async function launchctl(...args: string[]) {
  const { stdout } = await exec('launchctl', args, { timeout: 15_000 });
  return stdout;
}

export const prefix = 'local.tickctl.';

export async function loadedNames(): Promise<Set<string>> {
  // launchctl(1) documents list's three columns. The format of print is unstable.
  const rows = (await launchctl('list')).split('\n');
  const names = new Set<string>();
  for (const row of rows) {
    const label = row.trim().split(/\s+/)[2];
    if (label?.startsWith(prefix)) {
      const name = label.slice(prefix.length);
      if (/^[a-zA-Z0-9._-]+$/.test(name)) names.add(name);
    }
  }
  return names;
}

const domain = () => `gui/${process.getuid!()}`;

export function bootstrap(file: string) {
  return launchctl('bootstrap', domain(), file);
}

export function bootout(name: string) {
  return launchctl('bootout', `${domain()}/${prefix}${name}`);
}
