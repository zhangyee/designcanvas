import { readdir, stat, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import { withTaskLock } from './lock.js';
import { getObject, inspectObject, verifyObject } from './object-store.js';
import { assetType } from './assets.js';
import { cleanupAssetInputs } from './asset-input.js';
import { assertSafePath, isFsError, openTask, syncDirectory, taskDirectory } from './paths.js';
import type { ProjectContext } from './project.js';
import { Sha256Schema, UuidSchema } from './schema.js';
import { readTask } from './tasks.js';

export interface GarbageCollectionResult { removedObjects: string[] }
/** Conservative graph tracing: any existing SHA-256 token in JSON is a reference,
 * including asset URLs and CSS. Unknown binary objects are leaves. Missing/corrupt
 * canonical roots abort before deletion.
 */
export async function collectGarbage(project: ProjectContext, taskId: string): Promise<GarbageCollectionResult> {
  await cleanupAssetInputs(project);
  return withTaskLock(project, taskId, async () => {
    try { await stat(taskDirectory(project, taskId, true)); return { removedObjects: [] }; } catch (error) { if (!isFsError(error, 'ENOENT')) throw error; }
    const task = openTask(project, taskId);
    const manifest = await readTask(project, taskId);
    const names = await readdir(join(task.root, 'objects'));
    const existing = new Set(names.filter(name => Sha256Schema.safeParse(name).success));
    const reachable = new Set<string>();
    const binary = new Set<string>((manifest.assets ?? []).map(asset => asset.object));
    const pending: string[] = [];
    const visit = (value: unknown): void => {
      if (typeof value === 'string') {
        if (existing.has(value)) pending.push(value);
        for (const match of value.matchAll(/(?:^|[^a-f0-9])([a-f0-9]{64})(?![a-f0-9])/g)) if (existing.has(match[1]!)) pending.push(match[1]!);
      } else if (Array.isArray(value)) value.forEach(visit);
      else if (value !== null && typeof value === 'object') {
        if ('assets' in value && Array.isArray(value.assets)) for (const asset of value.assets) if (asset && typeof asset === 'object' && 'object' in asset && typeof asset.object === 'string' && 'mediaType' in asset) binary.add(asset.object);
        Object.values(value).forEach(visit);
      }
    };
    // Required canonical roots must exist; do not silently collect around a broken manifest.
    pending.push(...manifest.variants.flatMap(variant => variant.artboards.map(artboard => artboard.object)), ...manifest.snapshots.map(snapshot => snapshot.manifestObject));
    if (manifest.briefObject) pending.push(manifest.briefObject);
    if (manifest.historyObject) pending.push(manifest.historyObject);
    pending.push(...binary);
    while (pending.length) {
      const sha = pending.pop()!;
      if (reachable.has(sha)) continue;
      if (binary.has(sha) || assetType((await inspectObject(task, sha)).head) !== 'application/octet-stream') { await verifyObject(task, sha); reachable.add(sha); continue; }
      const bytes = await getObject(task, sha);
      reachable.add(sha);
      let parsed: unknown;
      try { parsed = JSON.parse(Buffer.from(bytes).toString()); } catch { continue; }
      visit(parsed);
    }
    const removedObjects: string[] = [];
    for (const name of existing) if (!reachable.has(name)) {
      await unlink(assertSafePath(project, join(task.root, 'objects', name)));
      removedObjects.push(name);
    }
    for (const name of names) if (name.startsWith('.object-') && UuidSchema.safeParse(name.slice(8)).success) {
      await unlink(assertSafePath(project, join(task.root, 'objects', name)));
    }
    for (const name of await readdir(task.root)) if (name.startsWith('task.json.') && name.endsWith('.tmp') && UuidSchema.safeParse(name.slice(10, -4)).success) {
      await unlink(assertSafePath(project, join(task.root, name)));
    }
    await syncDirectory(project, join(task.root, 'objects'));
    await syncDirectory(project, task.root);
    return { removedObjects: removedObjects.sort() };
  });
}
