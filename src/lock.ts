import { mkdir, mkdtemp, readdir, rename, rm, unlink, writeFile } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ESRCH') return false;
    throw error;
  }
}

async function acquire(candidate: string, path: string) {
  for (;;) {
    try {
      // A nonempty directory cannot be replaced by rename on either platform.
      await rename(candidate, path);
      return;
    } catch (error) {
      const { code } = error as NodeJS.ErrnoException;
      if (code !== 'EEXIST' && code !== 'ENOTEMPTY') throw error;
    }

    try {
      const [owner] = await readdir(path);
      if (!owner) continue;
      if (!/^[1-9]\d*$/.test(owner)) throw new Error(`Invalid lock: ${path}`);
      if (isAlive(Number(owner))) throw new Error(`Lock busy: ${basename(path)} (PID ${owner})`);
      // Only remove this stale owner's file, never a concurrent winner's directory.
      await unlink(join(path, owner));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
  }
}

/** Serialize updates across CLI processes, including manual and scheduled runs. */
export async function withLock<T>(path: string, action: () => Promise<T>): Promise<T> {
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  const candidate = await mkdtemp(`${path}.`);
  try {
    await writeFile(join(candidate, String(process.pid)), '');
    await acquire(candidate, path);
    try {
      return await action();
    } finally {
      await rename(path, candidate);
    }
  } finally {
    await rm(candidate, { recursive: true, force: true });
  }
}
