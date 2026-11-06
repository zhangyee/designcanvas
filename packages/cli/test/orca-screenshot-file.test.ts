import { randomUUID } from 'node:crypto';
import { chmod, link, lstat, mkdir, mkdtemp, readFile, rename, rm, symlink, truncate, writeFile } from 'node:fs/promises';
import { writeFileSync, renameSync, truncateSync, linkSync } from 'node:fs';
import * as childProcess from 'node:child_process';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { readOrcaScreenshot } from '../src/export/secure-publisher.js';
vi.mock('node:child_process', { spy: true });
const roots: string[] = [];
afterEach(async () => { vi.restoreAllMocks(); vi.unstubAllEnvs(); for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true }); });
async function fixture() {
  const root = await mkdtemp(join(tmpdir(), 'dc-orca-file-')); roots.push(root); vi.stubEnv('TMPDIR', root);
  const directory = join(root, 'orca-browser-screenshots'); await mkdir(directory, { mode: 0o700 });
  const path = join(directory, randomUUID() + '-screenshot.png'); const bytes = await readFile(resolve('packages/cli/test/fixtures/screenshot-400x300.png'));
  await writeFile(path, bytes, { mode: 0o600 }); return { root, directory, path, bytes, expiry: new Date(Date.now() + 60000).toISOString() };
}
it('reads exact host bytes while preserving its regular file and inode', async () => {
  const f = await fixture(); const before = await lstat(f.path);
  expect(await readOrcaScreenshot(f.path, f.expiry)).toEqual(f.bytes); expect((await lstat(f.path)).ino).toBe(before.ino);
});
it.each(['outside', 'traversal', 'name', 'missing', 'expired', 'invalid-expiry', 'unbounded-expiry', 'symlink', 'hardlink', 'directory', 'public-file', 'public-parent', 'parent-symlink', 'oversize', 'empty'])('refuses %s host transport without deleting any files', async kind => {
  const f = await fixture(); let path = f.path; let expiry = f.expiry;
  if (kind === 'outside') { path = join(f.root, 'outside.png'); await writeFile(path, f.bytes); }
  if (kind === 'traversal') path = f.directory + '/../orca-browser-screenshots/' + path.split('/').at(-1);
  if (kind === 'name') { path = join(f.directory, 'arbitrary.png'); await writeFile(path, f.bytes); }
  if (kind === 'missing') await rm(path);
  if (kind === 'expired') expiry = new Date(Date.now() - 1).toISOString();
  if (kind === 'invalid-expiry') expiry = 'not a time';
  if (kind === 'unbounded-expiry') expiry = new Date(Date.now() + 2 * 86400000).toISOString();
  if (kind === 'symlink') { await rename(path, path + '.owned'); await symlink(path + '.owned', path); }
  if (kind === 'hardlink') await link(path, path + '.owned');
  if (kind === 'directory') { await rm(path); await mkdir(path); }
  if (kind === 'public-file') await chmod(path, 0o644);
  if (kind === 'public-parent') await chmod(f.directory, 0o755);
  if (kind === 'parent-symlink') { await rename(f.directory, f.directory + '.owned'); await symlink(f.directory + '.owned', f.directory); }
  if (kind === 'oversize') await truncate(path, 192 * 1024 * 1024 + 1);
  if (kind === 'empty') await truncate(path, 0);
  await expect(readOrcaScreenshot(path, expiry)).rejects.toMatchObject({ code: 'INVALID_SCREENSHOT' });
  if (kind !== 'missing') expect(await lstat(path)).toBeDefined();
});
it.each(['mutated', 'replaced', 'grown', 'expired-during-read', 'hardlinked-during-read'])('rejects a host file %s at the actual descriptor read boundary', async kind => {
  const f = await fixture(); const { spawn } = await vi.importActual<typeof import('node:child_process')>('node:child_process'); let injected = false;
  vi.spyOn(childProcess, 'spawn').mockImplementation(((...args: Parameters<typeof childProcess.spawn>) => {
    const child = spawn(...args);
    if (args[0] === '/usr/bin/osascript' && child.stdin) {
      const write = child.stdin.write.bind(child.stdin);
      child.stdin.write = ((chunk: string, ...rest: unknown[]) => {
        const request = JSON.parse(Buffer.from(String(chunk).trim(), 'base64').toString());
        if (!injected && request.op === 'read') {
          injected = true;
          if (kind === 'grown') truncateSync(f.path, 192 * 1024 * 1024 + 1);
          else if (kind === 'expired-during-read') vi.spyOn(Date, 'now').mockReturnValue(Date.parse(f.expiry) + 1);
          else if (kind === 'hardlinked-during-read') linkSync(f.path, f.path + '.owned');
          else { if (kind === 'replaced') renameSync(f.path, f.path + '.owned'); writeFileSync(f.path, Buffer.alloc(f.bytes.length, 7), { mode: 0o600 }); }
        }
        return (write as Function)(chunk, ...rest);
      }) as typeof child.stdin.write;
    }
    return child;
  }) as typeof childProcess.spawn);
  await expect(readOrcaScreenshot(f.path, f.expiry)).rejects.toMatchObject({ code: 'INVALID_SCREENSHOT' });
  expect(injected).toBe(true); expect(await lstat(f.path)).toBeDefined();
  if (kind === 'mutated' || kind === 'replaced') expect(await readFile(f.path)).toEqual(Buffer.alloc(f.bytes.length, 7));
});


it.each(['file', 'directory'])('refuses extra ACL grants on the screenshot %s without changing them', async kind => {
  const f = await fixture(); const { execFileSync } = await vi.importActual<typeof import('node:child_process')>('node:child_process');
  const target = kind === 'file' ? f.path : f.directory;
  execFileSync('/bin/chmod', ['+a', 'everyone allow read', target]);
  const before = execFileSync('/bin/ls', ['-lde', target], { encoding: 'utf8' });
  await expect(readOrcaScreenshot(f.path, f.expiry)).rejects.toMatchObject({ code: 'INVALID_SCREENSHOT' });
  expect(execFileSync('/bin/ls', ['-lde', target], { encoding: 'utf8' })).toBe(before);
  expect(await readFile(f.path)).toEqual(f.bytes);
});
