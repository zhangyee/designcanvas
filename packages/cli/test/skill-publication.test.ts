import { mkdir, mkdtemp, lstat, readdir, rm } from 'node:fs/promises';
import { mkdirSync, renameSync } from 'node:fs';
import * as childProcess from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { openOwnedEntryMover } from '../src/export/secure-publisher.js';
vi.mock('node:child_process', { spy: true });
const roots: string[] = [];
afterEach(async () => { vi.restoreAllMocks(); for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true }); });
it.each(['source', 'parent'])('refuses an entry %s replaced at the actual exclusive syscall boundary', async kind => {
  const root = await mkdtemp(join(tmpdir(), 'dc-entry-race-')); roots.push(root); const parent = join(root, 'skills'); await mkdir(parent, { mode: 0o755 });
  await mkdir(join(parent, 'stage')); const source = await lstat(join(parent, 'stage')); let injected = false;
  const { spawn } = await vi.importActual<typeof import('node:child_process')>('node:child_process');
  vi.spyOn(childProcess, 'spawn').mockImplementation(((...args: Parameters<typeof childProcess.spawn>) => {
    const child = spawn(...args);
    if (args[0] === '/usr/bin/osascript' && child.stdin) {
      const write = child.stdin.write.bind(child.stdin);
      child.stdin.write = ((chunk: string, ...rest: unknown[]) => {
        const request = JSON.parse(Buffer.from(String(chunk).trim(), 'base64').toString());
        if (!injected && request.op === 'renameExclusive') {
          injected = true;
          if (kind === 'source') { renameSync(join(parent, 'stage'), join(root, 'retained-stage')); mkdirSync(join(parent, 'stage')); }
          else { renameSync(parent, join(root, 'retained-parent')); mkdirSync(parent); }
        }
        return (write as Function)(chunk, ...rest);
      }) as typeof child.stdin.write;
    }
    return child;
  }) as typeof childProcess.spawn);
  const mover = await openOwnedEntryMover(parent);
  try { await expect(mover.move('stage', 'designcanvas', `${source.dev}:${source.ino}`, true)).rejects.toThrow(); }
  finally { await mover.close(); }
  expect(injected).toBe(true);
  if (kind === 'source') { expect(await readdir(parent)).toEqual(['stage']); expect((await lstat(join(root, 'retained-stage'))).ino).toBe(source.ino); }
  else { expect(await readdir(parent)).toEqual([]); expect(await readdir(join(root, 'retained-parent'))).toEqual(['stage']); }
});
