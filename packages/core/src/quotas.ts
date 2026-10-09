import { DesignCanvasError } from './errors.js';
import { getObject } from './object-store.js';
import type { TaskContext } from './paths.js';
import type { TaskManifestV1 } from './schema.js';

function count(value: number): void {
  if (!Number.isSafeInteger(value) || value < 0) throw new DesignCanvasError('INVALID_QUOTA_INPUT', 'Quota quantities must be nonnegative safe integers');
}
export function checkAssetQuota(currentBytes: number, additionalBytes: number): void {
  count(currentBytes); count(additionalBytes);
  if (currentBytes > 500_000_000 - additionalBytes) throw new DesignCanvasError('ASSET_QUOTA_EXCEEDED', 'Task local assets exceed 500 MB');
}
export function checkArtboardQuota(manifest: TaskManifestV1, additionalArtboards = 0): void {
  count(additionalArtboards);
  const current = manifest.variants.reduce((total, variant) => total + variant.artboards.length, 0);
  if (current > 30 - additionalArtboards) throw new DesignCanvasError('ARTBOARD_QUOTA_EXCEEDED', 'A task supports at most 30 artboards');
}
/** Asset references are supplied separately: arbitrary JSON/history objects are not assets. */
export async function countAssetBytes(task: TaskContext, assetObjects: Iterable<string>): Promise<number> {
  let total = 0;
  for (const sha of new Set(assetObjects)) total += (await getObject(task, sha)).byteLength;
  count(total);
  return total;
}
