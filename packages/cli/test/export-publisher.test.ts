import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { chmod, lstat, mkdir, mkdtemp, readFile, readdir, realpath, rename, rm, symlink, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { openPublisher } from '../src/export/secure-publisher.js';

const roots: string[] = []; const publishers: Awaited<ReturnType<typeof openPublisher>>[] = [];
afterEach(async () => { await Promise.all(publishers.splice(0).map(publisher => publisher.close())); await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true }))); });
async function fixture() {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'designcanvas-publisher-'))); roots.push(root);
  const canonicalRoot = join(root, '.designcanvas'); await mkdir(canonicalRoot, { mode: 0o700 });
  const outputDirectory = join(root, 'output');
  return { root, canonicalRoot, outputDirectory };
}
async function publisher(input: { canonicalRoot: string; outputDirectory: string }) { const value = await openPublisher(input); publishers.push(value); return value; }
it('publishes private files atomically without overwriting files or symlinks', async () => {
  const f = await fixture(); const output = await publisher(f);
  await output.publish('board.png', Buffer.from('first'));
  expect((await lstat(join(f.outputDirectory, 'board.png'))).mode & 0o777).toBe(0o600);
  expect((await lstat(f.outputDirectory)).mode & 0o777).toBe(0o700);
  await expect(output.publish('board.png', Buffer.from('replacement'))).rejects.toMatchObject({ code: 'DESTINATION_EXISTS' });
  await symlink(join(f.canonicalRoot, 'manifest.json'), join(f.outputDirectory, 'manifest.json'));
  await expect(output.publish('manifest.json', Buffer.from('{}'))).rejects.toMatchObject({ code: 'DESTINATION_EXISTS' });
  await output.finish(); expect(await readFile(join(f.outputDirectory, 'board.png'), 'utf8')).toBe('first'); expect(await readdir(f.canonicalRoot)).toEqual([]);
});
it('rejects symlink and canonical output ancestors before creating descendants', async () => {
  const f = await fixture(); await symlink(f.canonicalRoot, join(f.root, 'alias'));
  for (const directory of [join(f.root, 'alias', 'new', 'deep'), join(f.canonicalRoot, 'new', 'deep')]) await expect(openPublisher({ ...f, outputDirectory: directory })).rejects.toMatchObject({ code: 'UNSAFE_PATH' });
  expect(await readdir(f.canonicalRoot)).toEqual([]);
});
it('rolls back earlier files when output permissions change and stays aborted', async () => {
  const f = await fixture(); const output = await publisher(f); await output.publish('board.png', Buffer.from('first'));
  await chmod(f.outputDirectory, 0o777);
  await expect(output.finish()).rejects.toMatchObject({ code: 'UNSAFE_PATH', details: { aborted: true, rolledBack: true, affectedDestinations: [] } });
  expect(await readdir(f.outputDirectory)).toEqual([]);
  await expect(output.publish('later.png', Buffer.from('later'))).rejects.toMatchObject({ code: 'UNSAFE_PATH' });
});
it('rolls back through a retained descriptor after movement and preserves user replacements', async () => {
  const f = await fixture(); const output = await publisher(f);
  await output.publish('board.png', Buffer.from('first')); await output.publish('manifest.json', Buffer.from('{}'));
  await unlink(join(f.outputDirectory, 'board.png')); await writeFile(join(f.outputDirectory, 'board.png'), 'user replacement');
  const moved = join(f.root, 'moved'); await rename(f.outputDirectory, moved); await symlink(f.canonicalRoot, f.outputDirectory);
  await expect(output.finish()).rejects.toMatchObject({ code: 'OUTPUT_DIRECTORY_MOVED', details: { rolledBack: true } });
  expect(await readdir(moved)).toEqual(['board.png']); expect(await readFile(join(moved, 'board.png'), 'utf8')).toBe('user replacement'); expect(await readdir(f.canonicalRoot)).toEqual([]);
});
it('rejects an exchanged private staging name and cleans the original held directory', async () => {
  const f = await fixture(); const output = await publisher(f); const pending = await output.prepare('board.png', Buffer.from('trusted'));
  const stage = join(f.outputDirectory, (await readdir(f.outputDirectory)).find(name => name.startsWith('.export-'))!); const moved = stage + '-moved';
  await rename(stage, moved); await mkdir(stage); await writeFile(join(stage, 'replacement'), 'unrelated');
  await expect(pending.commit()).rejects.toMatchObject({ code: 'OUTPUT_SOURCE_CHANGED', details: { rolledBack: true } });
  expect(await readdir(f.outputDirectory)).toEqual([stage.slice(f.outputDirectory.length + 1)]);
  expect(await readFile(join(stage, 'replacement'), 'utf8')).toBe('unrelated');
});
it('detects in-place source corruption and final published content changes', async () => {
  const f = await fixture(); const output = await publisher(f); const pending = await output.prepare('board.png', Buffer.from('trusted'));
  const stage = join(f.outputDirectory, (await readdir(f.outputDirectory)).find(name => name.startsWith('.export-'))!);
  const source = join(stage, (await readdir(stage))[0]!); await writeFile(source, 'changed');
  await expect(pending.commit()).rejects.toMatchObject({ code: 'OUTPUT_SOURCE_CHANGED' }); expect(await readdir(f.outputDirectory)).toEqual([]);
  const next = await publisher({ ...f, outputDirectory: join(f.root, 'next') }); await next.publish('board.png', Buffer.from('first'));
  await writeFile(join(f.root, 'next', 'board.png'), 'other');
  await expect(next.finish()).rejects.toMatchObject({ code: 'OUTPUT_SOURCE_CHANGED', details: { rolledBack: true } }); expect(await readdir(join(f.root, 'next'))).toEqual([]);
});
it('reports uncertain retained destinations when rollback cannot unlink', async () => {
  const f = await fixture(); const output = await publisher(f); await output.publish('board.png', Buffer.from('first'));
  await chmod(f.outputDirectory, 0o000);
  try { await expect(output.finish()).rejects.toMatchObject({ code: 'ROLLBACK_FAILED', details: { rolledBack: false, affectedDestinations: [join(f.outputDirectory, 'board.png')] } }); }
  finally { await chmod(f.outputDirectory, 0o700); }
  expect(await readFile(join(f.outputDirectory, 'board.png'), 'utf8')).toBe('first');
});
it('rejects untrusted mutation ACLs and clears inherited read ACLs on new private objects', async () => {
  const f = await fixture(); await mkdir(f.outputDirectory, { mode: 0o700 }); const exec = promisify(execFile);
  await exec('/bin/chmod', ['+a', 'everyone allow write,delete_child', f.outputDirectory]);
  await expect(openPublisher(f)).rejects.toMatchObject({ code: 'UNSAFE_PATH' });
  await exec('/bin/chmod', ['-N', f.outputDirectory]);
  await exec('/bin/chmod', ['+a', 'everyone allow read,execute,file_inherit,directory_inherit', f.outputDirectory]);
  const output = await publisher(f); await output.publish('board.png', Buffer.from('first')); await output.finish();
  expect((await exec('/bin/ls', ['-lne', join(f.outputDirectory, 'board.png')])).stdout).not.toContain('allow');
});
it('does not claim rollback after the descriptor-owning subprocess dies', async () => {
  const f = await fixture(); const exec = promisify(execFile);
  const children = async () => (await exec('/bin/ps', ['-axo', 'pid=,ppid=,comm='])).stdout.split('\n').map(line => line.trim().split(/\s+/)).filter(parts => Number(parts[1]) === process.pid && parts[2] === '/usr/bin/osascript').map(parts => Number(parts[0]));
  const before = await children(); const output = await publisher(f); await output.publish('board.png', Buffer.from('first'));
  const owned = (await children()).filter(pid => !before.includes(pid)); expect(owned).toHaveLength(1); process.kill(owned[0]!, 'SIGKILL');
  await expect(output.finish()).rejects.toMatchObject({ code: 'ROLLBACK_FAILED', details: { rolledBack: false, affectedDestinations: [join(f.outputDirectory, 'board.png')] } });
  expect(await readFile(join(f.outputDirectory, 'board.png'), 'utf8')).toBe('first');
});
it('preserves honest uncertainty when the handle owner dies before a prepared commit', async () => {
  const f = await fixture(); const exec = promisify(execFile);
  const children = async () => (await exec('/bin/ps', ['-axo', 'pid=,ppid=,comm='])).stdout.split('\n').map(line => line.trim().split(/\s+/)).filter(parts => Number(parts[1]) === process.pid && parts[2] === '/usr/bin/osascript').map(parts => Number(parts[0]));
  const before = await children(); const output = await publisher(f); const pending = await output.prepare('board.png', Buffer.from('private pending'));
  const owned = (await children()).filter(pid => !before.includes(pid)); expect(owned).toHaveLength(1); process.kill(owned[0]!, 'SIGKILL');
  await expect(pending.commit()).rejects.toMatchObject({ code: 'ROLLBACK_FAILED', details: { rolledBack: false } });
});
