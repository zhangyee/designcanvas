import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { chmod, lstat, mkdir, mkdtemp, readFile, readdir, realpath, rename, rm, symlink, unlink, writeFile } from 'node:fs/promises';
import { tmpdir, userInfo } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { interceptPublisherBridge } from './fixtures/publisher-bridge.js';
import { BridgeError } from '../src/export/filesystem-bridge.js';
import { openPublisher } from '../src/export/secure-publisher.js';

const roots: string[] = []; const publishers: Awaited<ReturnType<typeof openPublisher>>[] = [];
afterEach(async () => { await Promise.all(publishers.splice(0).map(publisher => publisher.close())); await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true }))); vi.restoreAllMocks(); });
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

it.each(['removed', 'symlink', 'inaccessible'] as const)('aborts a batch when its identified stage becomes %s before acquisition', async change => {
  const f = await fixture(); let armed = false; let capturedName: string | undefined; let actualOpenFailure = false;
  await writeFile(join(f.canonicalRoot, 'keep'), 'canonical data', { mode: 0o600 });
  interceptPublisherBridge(async (operation, forward) => {
    if (armed && operation.op === 'statat' && String(operation.name).startsWith('.export-')) {
      const result = await forward(); armed = false; capturedName = String(operation.name);
      const path = join(f.outputDirectory, capturedName);
      if (change === 'inaccessible') await chmod(path, 0o000);
      else { await rm(path, { recursive: true }); if (change === 'symlink') await symlink(f.canonicalRoot, path); }
      return result;
    }
    try { return await forward(); }
    catch (error) { if (operation.op === 'open' && operation.name === capturedName && error instanceof BridgeError) actualOpenFailure = true; throw error; }
  });
  const output = await publisher(f); await output.publish('earlier.png', Buffer.from('earlier')); armed = true;
  await expect(output.prepare('later.png', Buffer.from('later'))).rejects.toMatchObject({ code: 'UNSAFE_PATH', details: { aborted: true, rolledBack: true, affectedDestinations: [] } });
  expect(actualOpenFailure).toBe(true); expect(capturedName).toBeDefined();
  await expect(lstat(join(f.outputDirectory, 'earlier.png'))).rejects.toMatchObject({ code: 'ENOENT' });
  expect(await readdir(f.outputDirectory)).toEqual(change === 'symlink' ? [capturedName] : []);
  if (change === 'symlink') expect((await lstat(join(f.outputDirectory, capturedName!))).isSymbolicLink()).toBe(true);
  expect(await readFile(join(f.canonicalRoot, 'keep'), 'utf8')).toBe('canonical data');
  await expect(output.publish('never.png', Buffer.from('never'))).rejects.toMatchObject({ details: { aborted: true } });
});
it('reports retained-stage uncertainty when acquisition failure also prevents identity-safe cleanup', async () => {
  const f = await fixture(); let armed = false; let capturedName: string | undefined;
  interceptPublisherBridge(async (operation, forward) => {
    const result = await forward();
    if (armed && operation.op === 'statat' && String(operation.name).startsWith('.export-')) {
      armed = false; capturedName = String(operation.name); await chmod(f.outputDirectory, 0o000);
    }
    return result;
  });
  const output = await publisher(f); await output.publish('earlier.png', Buffer.from('earlier')); armed = true;
  try {
    await expect(output.prepare('later.png', Buffer.from('later'))).rejects.toMatchObject({ code: 'ROLLBACK_FAILED', details: { aborted: true, rolledBack: false, affectedDestinations: expect.arrayContaining([join(f.outputDirectory, 'earlier.png')]) } });
  } finally { await chmod(f.outputDirectory, 0o700); }
  expect(capturedName).toBeDefined();
  await expect(output.finish()).rejects.toMatchObject({ code: 'ROLLBACK_FAILED', details: { affectedDestinations: expect.arrayContaining([join(f.outputDirectory, capturedName!)]) } });
  expect(await readFile(join(f.outputDirectory, 'earlier.png'), 'utf8')).toBe('earlier');
  expect((await lstat(join(f.outputDirectory, capturedName!))).isDirectory()).toBe(true);
});

it.each(['prepare', 'commit', 'finish'] as const)('rechecks a late output mutation ACL at %s and rolls back the batch', async boundary => {
  const f = await fixture(); const output = await publisher(f); const exec = promisify(execFile);
  await output.publish('earlier.png', Buffer.from('earlier'));
  const pending = boundary === 'commit' ? await output.prepare('later.png', Buffer.from('later')) : undefined;
  const before = await lstat(f.outputDirectory); await exec('/bin/chmod', ['+a', 'everyone allow write,delete_child', f.outputDirectory]);
  expect((await lstat(f.outputDirectory)).mode & 0o777).toBe(before.mode & 0o777);
  const operation = boundary === 'prepare' ? output.prepare('later.png', Buffer.from('later')) : boundary === 'commit' ? pending!.commit() : output.finish();
  await expect(operation).rejects.toMatchObject({ code: 'UNSAFE_PATH', details: { aborted: true, rolledBack: true, affectedDestinations: [] } });
  expect(await readdir(f.outputDirectory)).toEqual([]);
  await exec('/bin/chmod', ['-N', f.outputDirectory]);
  await expect(output.publish('after-repair.png', Buffer.from('never'))).rejects.toMatchObject({ details: { aborted: true } });
});
it.each(['staging', 'source', 'published'] as const)('rejects a mutation ACL added to the held %s inode', async target => {
  const f = await fixture(); const output = await publisher(f); const exec = promisify(execFile);
  await output.publish('earlier.png', Buffer.from('earlier')); const pending = await output.prepare('later.png', Buffer.from('later'));
  const stage = join(f.outputDirectory, (await readdir(f.outputDirectory)).find(name => name.startsWith('.export-'))!);
  const source = join(stage, (await readdir(stage))[0]!);
  if (target === 'published') await pending.commit();
  const path = target === 'staging' ? stage : target === 'source' ? source : join(f.outputDirectory, 'later.png');
  const before = await lstat(path); await exec('/bin/chmod', ['+a', 'everyone allow write', path]); const after = await lstat(path);
  expect({ ino: after.ino, mode: after.mode }).toEqual({ ino: before.ino, mode: before.mode });
  await expect(target === 'published' ? output.finish() : pending.commit()).rejects.toMatchObject({ code: 'UNSAFE_PATH', details: { aborted: true, rolledBack: true, affectedDestinations: [] } });
  expect(await readdir(f.outputDirectory)).toEqual([]);
});
it('accepts deny and trusted-user ACLs while clearing inherited ACLs on new private objects', async () => {
  const f = await fixture(); const exec = promisify(execFile); const parent = join(f.root, 'trusted-acl'); await mkdir(parent, { mode: 0o700 });
  const entries = ['everyone deny delete', 'everyone allow read,execute,file_inherit,directory_inherit', `user:${userInfo().username} allow write,append,delete,file_inherit,directory_inherit`, 'user:root allow write,file_inherit,directory_inherit'];
  try {
    for (const entry of entries) await exec('/bin/chmod', ['+a', entry, parent]);
    const outputDirectory = join(parent, 'output'); const output = await publisher({ ...f, outputDirectory });
    expect((await exec('/bin/ls', ['-lnde', outputDirectory])).stdout).not.toMatch(/^\s*\d+: /m);
    await exec('/bin/chmod', ['+a', 'everyone allow read,execute,file_inherit,directory_inherit', outputDirectory]);
    const pending = await output.prepare('board.png', Buffer.from('trusted'));
    const stage = join(outputDirectory, (await readdir(outputDirectory)).find(name => name.startsWith('.export-'))!); const source = join(stage, (await readdir(stage))[0]!);
    for (const path of [stage, source]) expect((await exec('/bin/ls', ['-lnde', path])).stdout).not.toMatch(/^\s*\d+: /m);
    await pending.commit(); await output.finish();
    expect(await readFile(join(outputDirectory, 'board.png'), 'utf8')).toBe('trusted');
    expect((await exec('/bin/ls', ['-lne', join(outputDirectory, 'board.png')])).stdout).not.toMatch(/^\s*\d+: /m);
    expect((await exec('/bin/ls', ['-lnde', parent])).stdout).toContain('deny delete');
  } finally { await exec('/bin/chmod', ['-N', parent]); }
});
it('rejects a replaced source inode before publishing attacker bytes', async () => {
  const f = await fixture(); const output = await publisher(f); await writeFile(join(f.canonicalRoot, 'keep'), 'canonical', { mode: 0o600 });
  await output.publish('earlier.png', Buffer.from('earlier')); const pending = await output.prepare('later.png', Buffer.from('trusted'));
  const stage = join(f.outputDirectory, (await readdir(f.outputDirectory)).find(name => name.startsWith('.export-'))!); const source = join(stage, (await readdir(stage))[0]!); const original = await lstat(source);
  await unlink(source); await writeFile(source, 'attacker', { mode: 0o600 }); expect((await lstat(source)).ino).not.toBe(original.ino);
  await expect(pending.commit()).rejects.toMatchObject({ code: 'OUTPUT_SOURCE_CHANGED', details: { aborted: true, rolledBack: true } });
  expect(await readdir(f.outputDirectory)).toEqual([]); expect(await readFile(join(f.canonicalRoot, 'keep'), 'utf8')).toBe('canonical');
});
it('rolls back only owned files after the held output moves into canonical storage', async () => {
  const f = await fixture(); const output = await publisher(f); await writeFile(join(f.canonicalRoot, 'keep'), 'canonical', { mode: 0o600 });
  await output.publish('earlier.png', Buffer.from('earlier')); await writeFile(join(f.outputDirectory, 'user.txt'), 'user file');
  const pending = await output.prepare('later.png', Buffer.from('later')); const moved = join(f.canonicalRoot, 'moved'); await rename(f.outputDirectory, moved);
  await expect(pending.commit()).rejects.toMatchObject({ code: 'OUTPUT_DIRECTORY_MOVED', details: { aborted: true, rolledBack: true, affectedDestinations: [] } });
  expect(await readdir(moved)).toEqual(['user.txt']); expect(await readFile(join(moved, 'user.txt'), 'utf8')).toBe('user file'); expect(await readFile(join(f.canonicalRoot, 'keep'), 'utf8')).toBe('canonical');
  await expect(output.publish('never.png', Buffer.from('never'))).rejects.toMatchObject({ details: { aborted: true } });
});
it.each([false, true])('accounts for directory fsync failure after publication and successful rollback unlinks (rollback sync also fails: %s)', async failRollbackSync => {
  const f = await fixture(); let outputFd: unknown; let armed = false; let failures = 0; const unlinked: string[] = [];
  interceptPublisherBridge(async (operation, forward) => {
    // Only this explicit durability-failure boundary is not forwarded. Link,
    // identity/hash checks, rollback unlinks and the other syncs are real JXA I/O.
    if (armed && operation.op === 'sync' && operation.fd === outputFd && (failRollbackSync || failures === 0)) { failures++; throw new BridgeError(5); }
    const result = await forward();
    if (operation.op === 'link') outputFd = operation.destinationFd;
    if (operation.op === 'unlink' && operation.fd === outputFd && ['earlier.png', 'later.png'].includes(String(operation.name))) unlinked.push(String(operation.name));
    return result;
  });
  const output = await publisher(f); await output.publish('earlier.png', Buffer.from('earlier')); armed = true;
  await expect(output.publish('later.png', Buffer.from('later'))).rejects.toMatchObject({
    ...(failRollbackSync ? { code: 'ROLLBACK_FAILED' } : {}),
    details: { aborted: true, rolledBack: !failRollbackSync, affectedDestinations: failRollbackSync ? [join(f.outputDirectory, 'earlier.png'), join(f.outputDirectory, 'later.png')] : [] },
  });
  expect(failures).toBe(failRollbackSync ? 2 : 1); expect(unlinked).toEqual(['earlier.png', 'later.png']);
  expect(await readdir(f.outputDirectory)).toEqual([]);
  if (failRollbackSync) await expect(output.finish()).rejects.toMatchObject({ code: 'ROLLBACK_FAILED', details: { rolledBack: false, affectedDestinations: [join(f.outputDirectory, 'earlier.png'), join(f.outputDirectory, 'later.png')] } });
});

it.each(['collision', 'integrity abort', 'successful link'] as const)('makes %s plus staging unlink failure terminal and retains cleanup ownership', async boundary => {
  const f = await fixture(); let stage = ''; let stageFd: unknown; let failCleanup = false; let realUnlinkFailures = 0;
  interceptPublisherBridge(async (operation, forward) => {
    if (failCleanup && operation.op === 'unlink' && operation.fd === stageFd) {
      await chmod(stage, 0o500);
      try { return await forward(); }
      catch (error) { if (error instanceof BridgeError && error.errno === 13) realUnlinkFailures++; throw error; }
      finally { await chmod(stage, 0o700); }
    }
    const result = await forward();
    if (operation.op === 'temporary') stageFd = operation.fd;
    return result;
  });
  const output = await publisher(f); await output.publish('earlier.png', Buffer.from('earlier'));
  await writeFile(join(f.outputDirectory, 'unrelated.txt'), 'keep');
  await writeFile(join(f.canonicalRoot, 'keep'), 'canonical', { mode: 0o600 });
  if (boundary === 'collision') await writeFile(join(f.outputDirectory, 'board.png'), 'pre-existing');
  const pending = await output.prepare('board.png', Buffer.from('trusted'));
  stage = join(f.outputDirectory, (await readdir(f.outputDirectory)).find(name => name.startsWith('.export-'))!);
  const source = join(stage, (await readdir(stage))[0]!);
  if (boundary === 'integrity abort') await writeFile(source, 'corrupted');
  failCleanup = true;
  const outcome = { code: 'ROLLBACK_FAILED', details: { aborted: true, rolledBack: false, affectedDestinations: [stage] } };
  await expect(pending.commit()).rejects.toMatchObject(outcome);
  expect(realUnlinkFailures).toBe(1);
  expect(await readFile(source, 'utf8')).toBe(boundary === 'integrity abort' ? 'corrupted' : 'trusted');
  await expect(output.publish('later.png', Buffer.from('never'))).rejects.toMatchObject(outcome);
  await expect(output.finish()).rejects.toMatchObject(outcome);
  await expect(lstat(join(f.outputDirectory, 'earlier.png'))).rejects.toMatchObject({ code: 'ENOENT' });
  await expect(lstat(join(f.outputDirectory, 'later.png'))).rejects.toMatchObject({ code: 'ENOENT' });
  if (boundary === 'collision') expect(await readFile(join(f.outputDirectory, 'board.png'), 'utf8')).toBe('pre-existing');
  else await expect(lstat(join(f.outputDirectory, 'board.png'))).rejects.toMatchObject({ code: 'ENOENT' });
  expect(await readFile(join(f.outputDirectory, 'unrelated.txt'), 'utf8')).toBe('keep');
  expect(await readFile(join(f.canonicalRoot, 'keep'), 'utf8')).toBe('canonical');
  failCleanup = false;
  await output.close();
  await expect(lstat(stage)).rejects.toMatchObject({ code: 'ENOENT' });
});

it('adds a moved retained stage to existing rollback uncertainty without deleting replacements', async () => {
  const f = await fixture(); let stageFd: unknown; let failCleanup = false;
  interceptPublisherBridge(async (operation, forward) => {
    if (failCleanup && operation.op === 'unlink' && (operation.fd === stageFd || operation.name === 'earlier.png')) throw new BridgeError(13);
    const result = await forward(); if (operation.op === 'temporary') stageFd = operation.fd; return result;
  });
  const output = await publisher(f); await output.publish('earlier.png', Buffer.from('earlier'));
  const pending = await output.prepare('board.png', Buffer.from('trusted'));
  const stage = join(f.outputDirectory, (await readdir(f.outputDirectory)).find(name => name.startsWith('.export-'))!);
  const moved = join(f.root, 'retained-stage'); await rename(stage, moved);
  await mkdir(stage); await writeFile(join(stage, 'replacement'), 'unrelated');
  failCleanup = true;
  const outcome = { code: 'ROLLBACK_FAILED', details: { aborted: true, rolledBack: false, affectedDestinations: [join(f.outputDirectory, 'earlier.png'), moved].sort() } };
  await expect(pending.commit()).rejects.toMatchObject(outcome);
  await expect(output.finish()).rejects.toMatchObject(outcome);
  await expect(output.publish('later.png', Buffer.from('never'))).rejects.toMatchObject(outcome);
  expect(await readFile(join(f.outputDirectory, 'earlier.png'), 'utf8')).toBe('earlier');
  expect(await readFile(join(stage, 'replacement'), 'utf8')).toBe('unrelated');
  expect((await readdir(moved)).length).toBe(1);
  failCleanup = false; await output.close();
  await expect(lstat(moved)).rejects.toMatchObject({ code: 'ENOENT' });
  expect(await readFile(join(stage, 'replacement'), 'utf8')).toBe('unrelated');
});

it('retains cleanup ownership when a stage moves after its cleanup path lookup', async () => {
  const f = await fixture(); let stageFd: unknown; let stage = ''; const moved = join(f.root, 'moved-during-cleanup'); let armed = false;
  interceptPublisherBridge(async (operation, forward) => {
    const result = await forward();
    if (operation.op === 'temporary') stageFd = operation.fd;
    if (armed && operation.op === 'openParent' && operation.fd === stageFd) {
      armed = false; await rename(stage, moved); await mkdir(stage); await writeFile(join(stage, 'replacement'), 'unrelated');
    }
    return result;
  });
  const output = await publisher(f); await output.publish('earlier.png', Buffer.from('earlier'));
  const pending = await output.prepare('board.png', Buffer.from('trusted'));
  stage = join(f.outputDirectory, (await readdir(f.outputDirectory)).find(name => name.startsWith('.export-'))!); armed = true;
  const outcome = { code: 'ROLLBACK_FAILED', details: { aborted: true, rolledBack: false, affectedDestinations: [moved] } };
  await expect(pending.commit()).rejects.toMatchObject(outcome);
  expect(await readdir(moved)).toEqual([]);
  expect(await readdir(f.outputDirectory)).toEqual([stage.slice(f.outputDirectory.length + 1)]);
  expect(await readFile(join(stage, 'replacement'), 'utf8')).toBe('unrelated');
  await expect(output.publish('later.png', Buffer.from('never'))).rejects.toMatchObject(outcome);
  await output.close(); await expect(lstat(moved)).rejects.toMatchObject({ code: 'ENOENT' });
  expect(await readFile(join(stage, 'replacement'), 'utf8')).toBe('unrelated');
});
