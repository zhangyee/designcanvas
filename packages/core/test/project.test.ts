import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmod, mkdir, readFile, realpath, stat, symlink, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { expect, it } from 'vitest';
import * as core from '../src/index.js';
import { fixture } from './storage-fixture.js';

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
  await core.initializeProject(projectRoot);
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
