import { constants } from 'node:fs';
import { lstat, open, readdir, rename, writeFile } from 'node:fs/promises';
import { createHash, randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { createPrivateExportDirectory, inspectPrivateExportDirectory, removeOwnedExportDirectory } from './secure-publisher.js';
import { orcaJson, selectLocalWorktree } from '../hosts/orca.js';

interface Owner { kind: 'designcanvas-export-v1'; identity: string; name: string; createdAt: number; pid: number; page?: { id: string; worktree: string; urlHash: string } }
const stageName = /^\.designcanvas-export-[a-f0-9-]{36}$/;
const ownedFile = /^(?:owner\.json|\.owner-[a-f0-9-]{36}\.tmp|[a-f0-9]{64}|[a-f0-9-]{36}\.dc\.html)$/;
const hash = (url: string) => createHash('sha256').update(url).digest('hex');
async function readOwner(root: string): Promise<Owner | undefined> {
  try {
    const directory = await lstat(root); if (!directory.isDirectory() || directory.isSymbolicLink() || directory.uid !== process.geteuid?.() || (directory.mode & 0o777) !== 0o700) return;
    const file = await open(join(root, 'owner.json'), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      const stat = await file.stat(); if (!stat.isFile() || stat.nlink !== 1 || stat.uid !== process.geteuid?.() || (stat.mode & 0o777) !== 0o600 || stat.size > 4096) return;
      const value = JSON.parse(await file.readFile('utf8')) as Owner;
      if (value.kind !== 'designcanvas-export-v1' || value.name !== basename(root) || !stageName.test(value.name) || value.identity !== `${directory.dev}:${directory.ino}` || !Number.isSafeInteger(value.createdAt) || value.createdAt <= 0 || !Number.isSafeInteger(value.pid) || value.pid < 1 || value.pid > 2147483647) return;
      if (value.page && (typeof value.page.id !== 'string' || !value.page.id || value.page.id.length > 256 || typeof value.page.worktree !== 'string' || value.page.worktree.length > 2048 || !/^[a-f0-9]{64}$/.test(value.page.urlHash))) return;
      return value;
    } finally { await file.close(); }
  } catch { return; }
}
async function remove(root: string, identity: string): Promise<boolean> {
  const owner = await readOwner(root); if (!owner || owner.identity !== identity) return false;
  const names = await readdir(root); if (names.some(name => !ownedFile.test(name))) return false;
  return removeOwnedExportDirectory(root, identity, names);
}
export async function createExportStaging(parent = tmpdir()) {
  const area = await createPrivateExportDirectory(parent);
  const owner: Owner = { kind: 'designcanvas-export-v1', identity: area.identity, name: basename(area.root), createdAt: Date.now(), pid: process.pid };
  try { await writeFile(join(area.root, 'owner.json'), JSON.stringify(owner), { mode: 0o600, flag: 'wx' }); }
  catch (error) { await removeOwnedExportDirectory(area.root, area.identity, await readdir(area.root)); throw error; }
  return {
    root: area.root,
    async recordPage(page: { id: string; worktree: string; url: string }) {
      owner.page = { id: page.id, worktree: page.worktree, urlHash: hash(page.url) };
      const temporary = join(area.root, `.owner-${randomUUID()}.tmp`);
      await writeFile(temporary, JSON.stringify(owner), { mode: 0o600, flag: 'wx' }); await rename(temporary, join(area.root, 'owner.json'));
    },
    close: () => remove(area.root, area.identity),
  };
}
/** An absent process, old marker, matching inode and private entries are all
 * required. Prefix/title/localhost alone never grants cleanup authority. */
export async function sweepExportStaging(parent = tmpdir()): Promise<void> {
  let names: string[]; try { names = await readdir(parent); } catch { return; }
  for (const name of names) {
    if (!stageName.test(name)) continue; const root = join(parent, name); const owner = await readOwner(root);
    if (!owner || Date.now() - owner.createdAt <= 3_600_000) continue;
    try { process.kill(owner.pid, 0); continue; } catch (error) { if (!(error && typeof error === 'object' && 'code' in error && error.code === 'ESRCH')) continue; }
    // A mode-bit check alone cannot authorize browser actions: inherited ACLs
    // could otherwise let another account alter the ownership descriptor.
    try { if ((await inspectPrivateExportDirectory(root, ['owner.json'])).identity !== owner.identity) continue; } catch { continue; }
    if (owner.page) {
      try {
        const selector = await selectLocalWorktree(owner.page.worktree);
        const result = await orcaJson<{ tab?: { browserPageId?: unknown; url?: unknown } }>('tab show', ['--page', owner.page.id, '--worktree', selector]);
        if (result.tab?.browserPageId === owner.page.id && typeof result.tab.url === 'string' && hash(result.tab.url) === owner.page.urlHash) await orcaJson('tab close', ['--page', owner.page.id, '--worktree', selector]);
      } catch { continue; } // Retain the ownership evidence for a later retry.
    }
    await remove(root, owner.identity);
  }
}
