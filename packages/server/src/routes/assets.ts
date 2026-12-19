import { ensureArtboardProjection, inspectObject, openTask, projectionReferencesAsset, readTaskView, streamObject, validateObjectId, verifyObject, assetType, DesignCanvasError } from '@designcanvas/core';
import type { ProjectContext } from '@designcanvas/core';
export { assetType, projectionReferencesAsset } from '@designcanvas/core';
export async function authorizedAsset(project: ProjectContext, taskId: string, sha: string) {
  validateObjectId(sha);
  const task = await readTaskView(project, taskId, 'none');
  for (const artboard of task.variants.flatMap(variant => variant.artboards)) {
    const projection = await ensureArtboardProjection(project, taskId, artboard.id);
    if (projectionReferencesAsset(projection, sha)) {
      const store = openTask(project, taskId); await verifyObject(store, sha); const info = await inspectObject(store, sha);
      return { mediaType: assetType(info.head), byteLength: info.byteLength, chunks: streamObject(store, sha) };
    }
  }
  throw new DesignCanvasError('ASSET_NOT_FOUND', 'Asset is not referenced by the authorized task');
}
