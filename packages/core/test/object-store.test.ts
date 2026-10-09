import { chmod, readFile, readdir, rename, stat, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import * as core from '../src/index.js';
import { fixture } from './storage-fixture.js';

const hello = Buffer.from('hello');
const helloSha = '2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824';
async function taskFixture() {
  const project = await core.initializeProject(await fixture());
  const manifest = await core.createTask(project, { name: 'Checkout' });
  return core.openTask(project, manifest.taskId);
}
it('deduplicates identical bytes within a task and writes private immutable objects', async () => {
  const task = await taskFixture();
  expect(await core.putObject(task, hello)).toBe(helloSha);
  expect(await core.putObject(task, hello)).toBe(helloSha);
  expect(await readFile(core.taskObjectPath(task, helloSha))).toEqual(hello);
  expect(await core.getObject(task, helloSha)).toEqual(hello);
  expect(await readdir(join(task.root, 'objects'))).toEqual([helloSha]);
  expect((await stat(core.taskObjectPath(task, helloSha))).mode & 0o777).toBe(0o600);
});
it('stores content separately across tasks and handles concurrent identical puts', async () => {
  const one = await taskFixture();
  const manifest = await core.createTask(one.project, { name: 'Other' });
  const two = core.openTask(one.project, manifest.taskId);
  expect(await Promise.all(Array.from({ length: 8 }, () => core.putObject(one, hello)))).toEqual(Array(8).fill(helloSha));
  await core.putObject(two, hello);
  expect((await stat(core.taskObjectPath(one, helloSha))).ino).not.toBe((await stat(core.taskObjectPath(two, helloSha))).ino);
  expect(await readdir(join(one.root, 'objects'))).toEqual([helloSha]);
});
it.each(['../secret', helloSha.toUpperCase(), 'a'.repeat(63), 'a'.repeat(65)])('rejects invalid object id %s', async sha => {
  const task = await taskFixture();
  await expect(core.getObject(task, sha)).rejects.toMatchObject({ code: 'INVALID_OBJECT_ID' });
});
it('rejects corrupt bytes on both reads and duplicate writes', async () => {
  const task = await taskFixture();
  await core.putObject(task, hello);
  await writeFile(core.taskObjectPath(task, helloSha), 'corrupt');
  await expect(core.getObject(task, helloSha)).rejects.toMatchObject({ code: 'OBJECT_CORRUPT' });
  await expect(core.putObject(task, hello)).rejects.toMatchObject({ code: 'OBJECT_CORRUPT' });
});
it('rejects an object symlink without reading its target', async () => {
  const task = await taskFixture();
  const outside = await fixture();
  const target = join(outside, 'secret');
  await writeFile(target, hello);
  await symlink(target, core.taskObjectPath(task, helloSha));
  await expect(core.getObject(task, helloSha)).rejects.toMatchObject({ code: 'UNSAFE_PATH' });
  await expect(core.putObject(task, hello)).rejects.toMatchObject({ code: 'UNSAFE_PATH' });
  expect(await readFile(target)).toEqual(hello);
});
it('captures the input bytes before asynchronous storage so caller mutation cannot corrupt an object', async () => {
  const task = await taskFixture();
  const input = Buffer.from('hello');
  const stored = core.putObject(task, input);
  input.fill(0);
  expect(await stored).toBe(helloSha);
  expect(await core.getObject(task, helloSha)).toEqual(hello);
});
it('rejects an escaped objects directory for reads and writes', async () => {
  const task = await taskFixture();
  const outside = await fixture();
  await writeFile(join(outside, helloSha), hello);
  await rename(join(task.root, 'objects'), join(task.root, 'old-objects'));
  await symlink(outside, join(task.root, 'objects'));
  await expect(core.getObject(task, helloSha)).rejects.toMatchObject({ code: 'UNSAFE_PATH' });
  await expect(core.putObject(task, Buffer.from('new'))).rejects.toMatchObject({ code: 'UNSAFE_PATH' });
  expect(await readdir(outside)).toEqual([helloSha]);
});
it('secures existing permissive object storage before returning object bytes', async () => {
  const task = await taskFixture();
  await core.putObject(task, hello);
  const object = join(task.root, 'objects', helloSha);
  await chmod(join(task.root, 'objects'), 0o755);
  await chmod(object, 0o644);
  expect(await core.getObject(task, helloSha)).toEqual(hello);
  expect((await stat(join(task.root, 'objects'))).mode & 0o777).toBe(0o700);
  expect((await stat(object)).mode & 0o777).toBe(0o600);
});
