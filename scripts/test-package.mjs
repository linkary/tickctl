// Exercise the release tarball in a temporary npm prefix without registering any jobs.
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, readFile, realpath, rm } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';

const exec = promisify(execFile);
const { version, repository } = JSON.parse(await readFile('package.json', 'utf8'));
const tarball = resolve(`tickctl-${version}.tgz`);
const { stdout: listing } = await exec('tar', ['-tzf', tarball]);
assert.deepEqual(listing.trimEnd().split('\n').sort(), [
  'package/LICENSE',
  'package/README.md',
  'package/dist/index.js',
  'package/package.json',
  'package/skills/tickctl/SKILL.md',
]);

const { stdout: manifest } = await exec('tar', ['-xOf', tarball, 'package/package.json']);
const pkg = JSON.parse(manifest);
assert.deepEqual(pkg.repository, repository);
assert.ok(!('scripts' in pkg));
assert.ok(!('devDependencies' in pkg));

const base = '/tmp/tickctl/data';
await mkdir(base, { recursive: true });
const prefix = await mkdtemp(join(base, 'install-'));
try {
  await exec('npm', [
    'install',
    '--global',
    '--prefix',
    prefix,
    '--ignore-scripts',
    '--no-audit',
    '--no-fund',
    tarball,
  ]);
  const binary = join(prefix, 'bin/tickctl');
  const options = { cwd: prefix, env: { ...process.env, HOME: prefix } };
  const cli = async (...args) => (await exec(binary, args, options)).stdout.trim();
  assert.equal(await cli('--version'), `tickctl ${version}`);
  assert.match(await cli('--help'), /tickctl set NAME WHEN/);

  const skill = await cli('skill');
  assert.equal(skill, await realpath(join(prefix, 'lib/node_modules/tickctl/skills/tickctl')));
  assert.deepEqual(JSON.parse(await cli('skill', '--json')), { path: skill });
  const text = await readFile(join(skill, 'SKILL.md'), 'utf8');
  assert.equal(text, await readFile('skills/tickctl/SKILL.md', 'utf8'));
  const frontmatter = text.match(/^---\n([\s\S]*?)\n---\n/)?.[1] ?? '';
  assert.match(frontmatter, /^name: tickctl$/m);
  assert.match(frontmatter, /^description: \S/m);
  console.log(`Verified tickctl@${version} package, CLI and Agent Skill`);
} finally {
  await rm(prefix, { recursive: true, force: true });
}
