import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach } from 'vitest';

const roots: string[] = [];
afterEach(async () => { await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true }))); });
export async function fixture(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'designcanvas-storage-'));
  roots.push(root);
  // Capture isolated runtime roots in each ProjectContext; never use the user's cache.
  process.env.DESIGNCANVAS_RUNTIME_ROOT = join(root, 'runtime');
  return root;
}
