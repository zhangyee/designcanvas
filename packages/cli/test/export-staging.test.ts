import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { lstat, mkdir, mkdtemp, readFile, readdir, rename, rm, symlink, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { randomUUID } from 'node:crypto';
import { afterEach, expect, it, vi } from 'vitest';
import { createExportStaging, sweepExportStaging } from '../src/export/staging-area.js';
const roots: string[] = [];
afterEach(async () => { vi.unstubAllEnvs(); await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true }))); });
async function root() { const path = await mkdtemp(join(tmpdir(), 'designcanvas-sweep-')); roots.push(path); return path; }
it('creates ACL-private staging before any design content and cleans only its own inode', async () => {
  const parent = await root(); const exec = promisify(execFile); await exec('/bin/chmod', ['+a', 'everyone allow read,execute,file_inherit,directory_inherit', parent]);
  const area = await createExportStaging(parent);
  expect((await exec('/bin/ls', ['-lnde', area.root])).stdout).not.toContain('allow');
  await writeFile(join(area.root, `${randomUUID()}.dc.html`), 'design', { mode: 0o600 });
  expect(await area.close()).toBe(true); await expect(lstat(area.root)).rejects.toMatchObject({ code: 'ENOENT' });
});
it('sweeps only old identity-marked owned staging, preserving fresh, active, unknown and replaced directories', async () => {
  const parent = await root(); const old = await createExportStaging(parent); const fresh = await createExportStaging(parent); const active = await createExportStaging(parent); const replaced = await createExportStaging(parent);
  const age = async (path: string, dead = true) => { const marker = JSON.parse(await readFile(join(path, 'owner.json'), 'utf8')); marker.createdAt = Date.now() - 3_700_000; if (dead) marker.pid = 2147483647; await writeFile(join(path, 'owner.json'), JSON.stringify(marker)); };
  await age(old.root); await age(active.root, false); await age(replaced.root);
  const unknown = join(parent, `.designcanvas-export-${randomUUID()}`); await mkdir(unknown, { mode: 0o700 }); await writeFile(join(unknown, 'keep'), 'user');
  const moved = replaced.root + '-moved'; await rename(replaced.root, moved); await mkdir(replaced.root, { mode: 0o700 }); await writeFile(join(replaced.root, 'owner.json'), await readFile(join(moved, 'owner.json')), { mode: 0o600 });
  await sweepExportStaging(parent);
  await expect(lstat(old.root)).rejects.toMatchObject({ code: 'ENOENT' });
  for (const path of [fresh.root, active.root, unknown, moved, replaced.root]) expect((await lstat(path)).isDirectory()).toBe(true);
});
it('never follows a swapped staging root or deletes unexpected files', async () => {
  const parent = await root(); const area = await createExportStaging(parent); const other = join(parent, 'other'); await mkdir(other); await writeFile(join(other, 'keep'), 'user');
  await rename(area.root, area.root + '-moved'); await symlink(other, area.root);
  expect(await area.close()).toBe(false); expect(await readdir(other)).toEqual(['keep']);
  const next = await createExportStaging(parent); await writeFile(join(next.root, 'unrelated'), 'user');
  expect(await next.close()).toBe(false); expect(await readFile(join(next.root, 'unrelated'), 'utf8')).toBe('user');
});

it('reclaims only a descriptor-matched stale export page and persists no credential', async () => {
  const parent = await root(); const area = await createExportStaging(parent); const token = randomUUID(); const url = `http://127.0.0.1:54321/e/${token}/board.dc.html`;
  await area.recordPage({ id: 'owned-export', worktree: parent, url });
  const raw = await readFile(join(area.root, 'owner.json'), 'utf8'); expect(raw).not.toContain(token); expect(raw).not.toContain(url);
  const owner = JSON.parse(raw); owner.pid = 2147483647; owner.createdAt = Date.now() - 3_700_000; await writeFile(join(area.root, 'owner.json'), JSON.stringify(owner));
  vi.stubEnv('ORCA_CLI_COMMAND', resolve('packages/cli/test/fixtures/fake-orca.mjs')); vi.stubEnv('FAKE_ORCA_MODE', 'export'); vi.stubEnv('FAKE_ORCA_LOG', join(parent, 'calls')); vi.stubEnv('FAKE_ORCA_PROJECT', parent); vi.stubEnv('FAKE_ORCA_TAB_URL', url);
  await sweepExportStaging(parent);
  const calls = (await readFile(join(parent, 'calls'), 'utf8')).trim().split('\n').map(line => JSON.parse(line) as string[]);
  expect(calls.filter(args => args[0] === 'tab' && args[1] === 'close')).toEqual([expect.arrayContaining(['--page', 'owned-export'])]);
  await expect(lstat(area.root)).rejects.toMatchObject({ code: 'ENOENT' });
});
it('checks staging ACL authority before acting on a stale page descriptor', async () => {
  const parent = await root(); const area = await createExportStaging(parent); const exec = promisify(execFile); const url = 'http://127.0.0.1:54321/e/test/board.dc.html';
  await area.recordPage({ id: 'protected-page', worktree: parent, url });
  const owner = JSON.parse(await readFile(join(area.root, 'owner.json'), 'utf8')); owner.pid = 2147483647; owner.createdAt = Date.now() - 3_700_000; await writeFile(join(area.root, 'owner.json'), JSON.stringify(owner));
  await exec('/bin/chmod', ['+a', 'everyone allow write,delete_child', area.root]);
  vi.stubEnv('ORCA_CLI_COMMAND', resolve('packages/cli/test/fixtures/fake-orca.mjs')); vi.stubEnv('FAKE_ORCA_MODE', 'export'); vi.stubEnv('FAKE_ORCA_LOG', join(parent, 'calls')); vi.stubEnv('FAKE_ORCA_PROJECT', parent); vi.stubEnv('FAKE_ORCA_TAB_URL', url);
  await sweepExportStaging(parent);
  await expect(readFile(join(parent, 'calls'))).rejects.toMatchObject({ code: 'ENOENT' }); expect((await lstat(area.root)).isDirectory()).toBe(true);
});
