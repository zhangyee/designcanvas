import { spawnSync } from 'node:child_process';
import { cp, lstat, mkdir, mkdtemp, readFile, readdir, readlink, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, expect, it } from 'vitest';

const roots: string[] = [];
afterEach(async () => { for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true }); });
async function fixture() {
  const root = await mkdtemp(join(tmpdir(), 'dc-link-skills-')); roots.push(root);
  const cwd = join(root, 'unrelated non node 中文'); await mkdir(cwd);
  return { root, cwd, skillsDir: join(root, 'user skills 中文') };
}
function run(cwd: string, args: string[], script = resolve('scripts/link-skills.mjs'), preload?: string) {
  return spawnSync(process.execPath, [...(preload ? ['--import', preload] : []), script, ...args], { cwd, encoding: 'utf8' });
}
it('links the whole canonical source from an unrelated cwd and preserves an idempotent link', async () => {
  const f = await fixture(); const args = ['--skills-dir', f.skillsDir];
  const first = run(f.cwd, args); expect(first.status, first.stderr).toBe(0); expect(first.stderr).toBe('');
  const link = join(f.skillsDir, 'design'); const before = await lstat(link);
  expect(before.isSymbolicLink()).toBe(true); expect(await realpath(link)).toBe(await realpath('skills/design'));
  expect((await readdir(f.skillsDir)).sort()).toEqual(['design']);
  expect(await readFile(join(link, 'references/first-use.md'))).toEqual(await readFile('skills/design/references/first-use.md'));
  const second = run(f.cwd, args); expect(second.status, second.stderr).toBe(0); expect(second.stdout).toMatch(/unchanged/i);
  expect((await lstat(link)).ino).toBe(before.ino); expect(await readdir(f.cwd)).toEqual([]);
});
it('uses the user skills directory by default without touching the real home', async () => {
  const f = await fixture(); const home = join(f.root, 'isolated home'); const preload = join(f.root, 'homedir.mjs');
  await writeFile(preload, `import os from 'node:os'; import { syncBuiltinESMExports } from 'node:module'; os.homedir = () => ${JSON.stringify(home)}; syncBuiltinESMExports();`);
  const linked = run(f.cwd, [], undefined, preload); expect(linked.status, linked.stderr).toBe(0);
  expect(await realpath(join(home, '.agents/skills/design'))).toBe(await realpath('skills/design'));
  expect(await readdir(join(home, '.agents/skills'))).toEqual(['design']);
});
it.each(['file', 'directory', 'foreign-link', 'broken-link'])('refuses and preserves an existing %s', async kind => {
  const f = await fixture(); await mkdir(f.skillsDir); const link = join(f.skillsDir, 'design'); const foreign = join(f.root, 'foreign');
  if (kind === 'file') await writeFile(link, 'keep file');
  else if (kind === 'directory') { await mkdir(link); await writeFile(join(link, 'notes.txt'), 'keep directory'); }
  else { if (kind === 'foreign-link') { await mkdir(foreign); await writeFile(join(foreign, 'notes.txt'), 'keep foreign'); } await symlink(foreign, link); }
  const before = await lstat(link); const result = run(f.cwd, ['--skills-dir', f.skillsDir]);
  expect(result.status).toBe(1); expect(result.stderr).not.toBe(''); expect((await lstat(link)).ino).toBe(before.ino);
  if (kind === 'file') expect(await readFile(link, 'utf8')).toBe('keep file');
  else if (kind === 'directory') expect(await readFile(join(link, 'notes.txt'), 'utf8')).toBe('keep directory');
  else { expect(await readlink(link)).toBe(foreign); if (kind === 'foreign-link') expect(await readFile(join(foreign, 'notes.txt'), 'utf8')).toBe('keep foreign'); else await expect(lstat(foreign)).rejects.toMatchObject({ code: 'ENOENT' }); }
});
it.each(['direct', 'destination-alias', 'ancestor-alias'])('refuses %s destination inside the repository before mkdir', async kind => {
  const f = await fixture(); let destination: string;
  // A private copied checkout keeps even an unsafe implementation away from the real source.
  const repo = join(f.root, 'checkout'); await mkdir(join(repo, 'scripts'), { recursive: true });
  await cp(resolve('scripts/link-skills.mjs'), join(repo, 'scripts/link-skills.mjs'));
  await cp(resolve('skills/design'), join(repo, 'skills/design'), { recursive: true });
  if (kind === 'direct') destination = join(repo, 'new/skills');
  else { const alias = join(f.root, 'alias'); await symlink(repo, alias); destination = kind === 'destination-alias' ? alias : join(alias, 'new/skills'); }
  const before = await readdir(repo); const result = run(f.cwd, ['--skills-dir', destination], join(repo, 'scripts/link-skills.mjs'));
  expect(result.status).toBe(1); expect(result.stderr).not.toBe(''); expect(await readdir(repo)).toEqual(before);
  await expect(lstat(join(repo, 'new'))).rejects.toMatchObject({ code: 'ENOENT' }); await expect(lstat(join(repo, 'design'))).rejects.toMatchObject({ code: 'ENOENT' });
});
it('preserves an entry inserted at the symlink publication syscall', async () => {
  const f = await fixture(); const preload = join(f.root, 'publication-race.mjs');
  await writeFile(preload, `import fs from 'node:fs/promises';\nimport { syncBuiltinESMExports } from 'node:module';\nconst original = fs.symlink;\nfs.symlink = async (...args) => { await fs.writeFile(args[1], 'raced user file', { flag: 'wx' }); return original(...args); };\nsyncBuiltinESMExports();\n`);
  const result = run(f.cwd, ['--skills-dir', f.skillsDir], undefined, preload);
  expect(result.status).toBe(1); expect(await readFile(join(f.skillsDir, 'design'), 'utf8')).toBe('raced user file');
  expect(await readdir(f.skillsDir)).toEqual(['design']);
});
it('keeps help read-only and rejects unsupported or relative options', async () => {
  const f = await fixture();
  const help = run(f.cwd, ['--help', '--skills-dir', f.skillsDir]); expect(help.status, help.stderr).toBe(0); expect(help.stdout).toContain('--skills-dir');
  await expect(lstat(f.skillsDir)).rejects.toMatchObject({ code: 'ENOENT' });
  for (const args of [['--skills-dir'], ['--skills-dir', 'relative'], ['--force'], ['unexpected'], ['--skills-dir', f.skillsDir, '--skills-dir', f.skillsDir]]) {
    const result = run(f.cwd, args); expect(result.status).toBe(1); expect(result.stderr).not.toBe('');
  }
  expect(await readdir(f.cwd)).toEqual([]); await expect(lstat(f.skillsDir)).rejects.toMatchObject({ code: 'ENOENT' });
});
const piModule = process.env.DESIGNCANVAS_PI_MODULE;
it.skipIf(!piModule)('loads the directory link through actual Pi, propagates source edits and cold prepares only canonical target data', async () => {
  const f = await fixture(); const repo = join(f.root, 'source checkout'); await mkdir(join(repo, 'scripts'), { recursive: true });
  await cp(resolve('scripts/link-skills.mjs'), join(repo, 'scripts/link-skills.mjs')); await cp(resolve('skills/design'), join(repo, 'skills/design'), { recursive: true });
  const identity = JSON.parse(await readFile('packages/cli/dist/runtime-identity.json', 'utf8'));
  for (const file of [...identity.files, { path: 'dist/runtime-identity.json' }]) { await mkdir(join(repo, 'packages/cli', file.path, '..'), { recursive: true }); await cp(join('packages/cli', file.path), join(repo, 'packages/cli', file.path)); }
  await writeFile(join(repo, 'package.json'), '{"name":"designcanvas","private":true,"workspaces":["packages/*"]}');
  expect(spawnSync('git', ['init', '-q', repo]).status).toBe(0);
  const linked = run(f.cwd, ['--skills-dir', f.skillsDir], join(repo, 'scripts/link-skills.mjs')); expect(linked.status, linked.stderr).toBe(0);
  const { loadSkills } = await import(/* @vite-ignore */ piModule!);
  const options = { cwd: f.cwd, agentDir: join(f.root, 'isolated-agent'), skillPaths: [f.skillsDir], includeDefaults: false };
  const loaded = loadSkills(options); expect(loaded.diagnostics).toEqual([]); expect(loaded.skills).toHaveLength(1); expect(loaded.skills[0]).toMatchObject({ name: 'design', filePath: join(f.skillsDir, 'design/SKILL.md') });
  const source = join(repo, 'skills/design/SKILL.md'); await writeFile(source, (await readFile(source, 'utf8')) + '\nSynthetic linked instruction refresh.\n');
  expect(await readFile(loaded.skills[0].filePath, 'utf8')).toContain('Synthetic linked instruction refresh.'); expect(loadSkills(options).diagnostics).toEqual([]);
  const wrapper = join(f.skillsDir, 'design/scripts/designcanvas.mjs');
  // Explicit process-local homedir seam isolates the existing user cache without overriding HOME.
  const preload = join(f.root, 'isolated-cache.mjs');
  await writeFile(preload, `import os from 'node:os'; import { syncBuiltinESMExports } from 'node:module'; os.homedir = () => ${JSON.stringify(join(f.root, 'cache-home'))}; syncBuiltinESMExports();`);
  await mkdir(join(f.root, 'cache-home'));
  const prepared = spawnSync(process.execPath, ['--import', preload, wrapper, 'prepare', '--project', f.cwd, '--json'], { cwd: f.cwd, encoding: 'utf8', env: { ...process.env, DESIGNCANVAS_RUNTIME_ROOT: join(f.root, 'state') } });
  expect(prepared.status, prepared.stderr).toBe(0); expect(JSON.parse(prepared.stdout)).toMatchObject({ ok: true, data: { prepared: true, mode: 'source' } }); expect(prepared.stderr).toBe('');
  expect(await readdir(f.cwd)).toEqual(['.designcanvas']);
});
