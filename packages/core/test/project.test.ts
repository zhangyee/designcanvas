import { execFileSync } from 'node:child_process';
import { once } from 'node:events';
import { createHash } from 'node:crypto';
import { chmod, mkdir, readFile, readdir, realpath, stat, symlink, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { expect, it } from 'vitest';
import * as core from '../src/index.js';
import { fixture } from './storage-fixture.js';
import { child } from './transaction-process.js';

it('normalizes aliases to the same real project identity without creating data on open', async () => {
  const root = await fixture();
  const alias = join(root, 'alias');
  await mkdir(join(root, 'app'));
  await symlink(join(root, 'app'), alias);
  const project = core.openProject(alias);
  expect(project.root).toBe(await realpath(join(root, 'app')));
  expect(project.projectHash).toBe(createHash('sha256').update(project.root).digest('hex'));
  expect(core.openProject(join(root, 'app', '..', 'app'))).toEqual(project);
  await expect(stat(project.dataRoot)).rejects.toMatchObject({ code: 'ENOENT' });
});

it('initializes private local data idempotently in a non-Git project', async () => {
  const root = await fixture();
  const project = await core.initializeProject(root);
  const first = await readFile(join(project.dataRoot, 'project.json'), 'utf8');
  expect(JSON.parse(first)).toMatchObject({ schemaVersion: 1, root: project.root, projectHash: project.projectHash });
  await core.initializeProject(root);
  expect(await readFile(join(project.dataRoot, 'project.json'), 'utf8')).toBe(first);
  expect((await stat(project.dataRoot)).mode & 0o777).toBe(0o700);
  expect((await stat(join(project.dataRoot, 'project.json'))).mode & 0o777).toBe(0o600);
  await expect(stat(join(root, '.gitignore'))).rejects.toMatchObject({ code: 'ENOENT' });
});

it('secures preexisting permissive project storage before accepting its metadata', async () => {
  const root = await fixture();
  const project = await core.initializeProject(root);
  const metadata = join(project.dataRoot, 'project.json');
  const before = await readFile(metadata, 'utf8');
  for (const directory of [project.dataRoot, join(project.dataRoot, 'tasks'), join(project.dataRoot, 'trash')]) await chmod(directory, 0o755);
  await chmod(metadata, 0o644);
  await core.initializeProject(root);
  for (const directory of [project.dataRoot, join(project.dataRoot, 'tasks'), join(project.dataRoot, 'trash')]) expect((await stat(directory)).mode & 0o777).toBe(0o700);
  expect((await stat(metadata)).mode & 0o777).toBe(0o600);
  expect(await readFile(metadata, 'utf8')).toBe(before);
});

it('secures permissive task directories and canonical manifests when reading a reopened project', async () => {
  const project = await core.initializeProject(await fixture());
  const task = await core.createTask(project, { name: 'Existing' });
  const taskRoot = join(project.dataRoot, 'tasks', task.taskId);
  const manifest = join(taskRoot, 'task.json');
  for (const directory of [project.dataRoot, join(project.dataRoot, 'tasks'), taskRoot]) await chmod(directory, 0o755);
  await chmod(manifest, 0o644);
  const reopened = core.openProject(project.root);
  expect(core.openTask(reopened, task.taskId).taskId).toBe(task.taskId);
  expect(await core.readTask(reopened, task.taskId)).toEqual(task);
  for (const directory of [project.dataRoot, join(project.dataRoot, 'tasks'), taskRoot]) expect((await stat(directory)).mode & 0o777).toBe(0o700);
  expect((await stat(manifest)).mode & 0o777).toBe(0o600);
});

it('returns a clear storage-permission error when existing metadata cannot be secured', async () => {
  const project = await core.initializeProject(await fixture());
  const path = join(project.dataRoot, 'project.json');
  await chmod(path, 0);
  try {
    await expect(core.initializeProject(project.root)).rejects.toMatchObject({ code: 'PRIVATE_STORAGE_PERMISSIONS' });
  } finally { await chmod(path, 0o600); }
});

it.each(['checkout', 'linked'])('adds only one local exclusion in a %s Git fixture', async kind => {
  const root = await fixture();
  const main = join(root, 'main');
  await mkdir(main);
  execFileSync('git', ['init', '-q', main]);
  execFileSync('git', ['-C', main, '-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '--allow-empty', '-qm', 'fixture']);
  const projectRoot = kind === 'linked' ? join(root, 'linked') : main;
  if (kind === 'linked') execFileSync('git', ['-C', main, 'worktree', 'add', '-q', '--detach', projectRoot]);
  const exclude = resolve(projectRoot, execFileSync('git', ['-C', projectRoot, 'rev-parse', '--git-path', 'info/exclude'], { encoding: 'utf8' }).trim());
  await writeFile(exclude, '# keep me\nexisting-rule\n');
  await core.ensureProject(projectRoot);
  await core.ensureProject(projectRoot);
  await core.initializeProject(projectRoot);
  expect(await readFile(exclude, 'utf8')).toBe('# keep me\nexisting-rule\n.designcanvas/\n');
  await expect(stat(join(projectRoot, '.gitignore'))).rejects.toMatchObject({ code: 'ENOENT' });
});

it('rejects a symlinked data directory before writing outside the project', async () => {
  const root = await fixture();
  const outside = await fixture();
  await symlink(outside, join(root, '.designcanvas'));
  await expect(core.initializeProject(root)).rejects.toMatchObject({ code: 'UNSAFE_PATH' });
  await expect(stat(join(outside, 'project.json'))).rejects.toMatchObject({ code: 'ENOENT' });
});


it('prepares project metadata without installing skills or modifying application files', async () => {
  const root = await fixture();
  const files = ['package.json', 'package-lock.json', 'AGENTS.md', 'design.md', 'app.ts'];
  for (const file of files) await writeFile(join(root, file), `user ${file}\n`);
  const project = await core.ensureProject(root);
  expect(Object.keys(project).sort()).toEqual(['dataRoot', 'projectHash', 'root', 'runtimeRoot']);
  expect((await readdir(project.dataRoot)).sort()).toEqual(['project.json', 'tasks', 'trash']);
  for (const file of files) expect(await readFile(join(root, file), 'utf8')).toBe(`user ${file}\n`);
  for (const name of ['.agents', '.claude']) await expect(stat(join(root, name))).rejects.toMatchObject({ code: 'ENOENT' });
  const before = await readFile(join(project.dataRoot, 'project.json'));
  expect(await core.ensureProject(root)).toEqual(project);
  expect(await readFile(join(project.dataRoot, 'project.json'))).toEqual(before);
  for (const name of ['', 'tasks', 'trash']) expect((await stat(join(project.dataRoot, name))).mode & 0o777).toBe(0o700);
  expect((await stat(join(project.dataRoot, 'project.json'))).mode & 0o777).toBe(0o600);
});

it('serializes project preparation across two real processes', async () => {
  const project = core.openProject(await fixture());
  const writers = Array.from({ length: 2 }, () => child(project, `console.log(JSON.stringify(await core.ensureProject(project.root, {runtimeRoot:project.runtimeRoot}))); process.disconnect();`));
  const results = await Promise.all(writers.map(writer => writer.exited));
  for (const result of results) { expect(result.code, result.stderr).toBe(0); expect(JSON.parse(result.stdout)).toEqual(project); }
  expect(JSON.parse(await readFile(join(project.dataRoot, 'project.json'), 'utf8'))).toMatchObject({ schemaVersion: 1, projectHash: project.projectHash, root: project.root });
});

it('waits for the project metadata lock and recovers its killed owner', async () => {
  const project = core.openProject(await fixture());
  const lockId = 'dc000000-0000-4000-8000-000000000012';
  const lockDirectory = await core.taskLockDirectory(project, lockId);
  const owner = child(project, `await core.withTaskLock(project, '${lockId}', async () => { process.send('held'); await new Promise(resolve => process.once('message', resolve)); });`);
  await Promise.race([once(owner.process, 'message'), owner.exited.then(result => { throw new Error(result.stderr); })]);
  let settled = false;
  const preparing = Promise.resolve().then(() => core.ensureProject(project.root, { runtimeRoot: project.runtimeRoot })).finally(() => { settled = true; });
  // Observe a rejection immediately too, so RED cannot leak an unhandled rejection.
  void preparing.catch(() => {});
  try {
    await expect.poll(async () => {
      const claim = (await readdir(lockDirectory)).find(name => name.startsWith(`${process.pid}-`) && name.endsWith('.json'));
      return claim ? JSON.parse(await readFile(join(lockDirectory, claim), 'utf8')).ticket : 0;
    }, { timeout: 8_000 }).toBeGreaterThan(0);
    expect(settled).toBe(false);
    await expect(stat(join(project.dataRoot, 'project.json'))).rejects.toMatchObject({ code: 'ENOENT' });
  } finally { owner.process.kill('SIGKILL'); await owner.exited; }
  await expect(preparing).resolves.toEqual(project);
  expect(await readdir(lockDirectory)).toEqual([]);
});

it.each(['corrupt', 'newer', 'root', 'hash'])('preserves %s project metadata on failed preparation', async kind => {
  const root = await fixture();
  const project = core.openProject(root);
  await mkdir(project.dataRoot);
  const bytes = kind === 'corrupt' ? '{partial secret' : JSON.stringify({ schemaVersion: kind === 'newer' ? 2 : 1, root: kind === 'root' ? '/another-project' : project.root, projectHash: kind === 'hash' ? '0'.repeat(64) : project.projectHash });
  await writeFile(join(project.dataRoot, 'project.json'), bytes);
  await expect(core.ensureProject(root)).rejects.toMatchObject({ code: 'INVALID_PROJECT' });
  expect(await readFile(join(project.dataRoot, 'project.json'), 'utf8')).toBe(bytes);
  expect(await readdir(project.dataRoot)).toEqual(['project.json']);
});

it.each(['data', 'metadata', 'tasks', 'trash'])('rejects a symlinked %s path without changing its target', async kind => {
  const root = await fixture(); const outside = await fixture();
  const target = join(outside, 'user.txt'); await writeFile(target, 'user bytes');
  const dataRoot = join(root, '.designcanvas');
  if (kind === 'data') await symlink(outside, dataRoot);
  else { await mkdir(dataRoot); await symlink(kind === 'metadata' ? target : outside, join(dataRoot, kind === 'metadata' ? 'project.json' : kind)); }
  await expect(core.ensureProject(root, { runtimeRoot: join(root, 'runtime') })).rejects.toMatchObject({ code: 'UNSAFE_PATH' });
  expect(await readFile(target, 'utf8')).toBe('user bytes');
  expect(await readdir(outside)).toEqual(['user.txt']);
});
