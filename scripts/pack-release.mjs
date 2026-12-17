// Stage only public files. Keep developer scripts and tool dependencies out of the release manifest.
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { promisify } from 'node:util';

const pkg = JSON.parse(await readFile('package.json', 'utf8'));
const { name, version, description, license, type, keywords, bin, engines, os, dependencies } = pkg;
const manifest = {
  name,
  version,
  description,
  license,
  repository: pkg.repository,
  type,
  keywords,
  bin,
  engines,
  os,
  dependencies,
};
const files = ['README.md', 'LICENSE', ...pkg.files];
const base = '/tmp/tickctl/data';
await mkdir(base, { recursive: true });
const stage = await mkdtemp(join(base, 'pack-'));
try {
  await writeFile(join(stage, 'package.json'), JSON.stringify(manifest, null, 2) + '\n');
  for (const file of files) {
    const target = join(stage, file);
    await mkdir(dirname(target), { recursive: true });
    await copyFile(file, target);
  }
  const { stdout } = await promisify(execFile)('npm', [
    'pack',
    stage,
    '--ignore-scripts',
    '--json',
  ]);
  const [packed] = JSON.parse(stdout);
  assert.deepEqual(packed.files.map((file) => file.path).sort(), ['package.json', ...files].sort());
  console.log(packed.filename, packed.size, 'bytes', packed.integrity);
} finally {
  await rm(stage, { recursive: true, force: true });
}
