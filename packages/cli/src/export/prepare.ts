import type { CanvasPresentation } from './canvas-presentation.js';
import { exportNames } from './naming.js';
import { constants } from 'node:fs';
import { open, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { ArtboardDocumentV1Schema, DesignCanvasError, ensureArtboardProjection, getObject, inspectObject, openTask, projectArtboard, readTask, streamObject, assetType, projectionReferencesAsset } from '@designcanvas/core';
import type { ArtboardDocumentV1, ProjectContext } from '@designcanvas/core';

export interface ItemResult {
  artboardId: string; taskRevision: number; artboardRevision: number | null; destination: string;
  logicalSize: { width: number; height: number } | null; pixelSize: { width: number; height: number } | null;
  captureScale?: 2 | 1 | 0.5 | 0.25; pageSize?: { width: number; height: number };
  ok: boolean; error?: { code: string; message: string };
}
export interface ExportInput { taskId: string; artboardIds?: string[] | undefined; outputDirectory: string; scale: 1 | 2 | 3; exportName?: string | undefined; overwrite?: boolean | undefined; pdfLayout?: 'pages' | 'canvas' | undefined; canvasPresentation?: CanvasPresentation | undefined; includeManifest?: boolean | undefined }
/** Freeze the manifest revision, refresh derived HTML, and copy validated local assets. */
export function validateExportOptions(input: ExportInput, format: 'png' | 'pdf'): void {
  const presentation = input.canvasPresentation;
  if (presentation !== undefined && (!presentation || typeof presentation !== 'object' || Array.isArray(presentation) || format !== 'pdf' || input.pdfLayout !== 'canvas' || !['dark', 'light', 'warm'].includes(presentation.theme) || !Number.isFinite(presentation.zoom) || presentation.zoom < .1 || presentation.zoom > 8 || Object.keys(presentation).some(key => key !== 'theme' && key !== 'zoom'))) throw new DesignCanvasError('INVALID_INPUT', 'Invalid canvas presentation');
  if (input.pdfLayout !== undefined && input.pdfLayout !== 'pages' && input.pdfLayout !== 'canvas' || input.includeManifest !== undefined && typeof input.includeManifest !== 'boolean' || format === 'png' && input.pdfLayout === 'canvas') throw new DesignCanvasError('INVALID_INPUT', 'Invalid export layout or manifest option');
}
export async function prepareExport(project: ProjectContext, value: ExportInput, format: 'png' | 'pdf', staging: string) {
  const outputDirectory = value.outputDirectory; const names = exportNames(format, value);
  const manifest = await readTask(project, value.taskId);
  const references = manifest.variants.flatMap(variant => variant.artboards);
  const ids = value.artboardIds ?? references.map(board => board.id);
  if (ids.length === 0) throw new DesignCanvasError('INVALID_INPUT', 'Select at least one artboard');
  const artboards: { artboardId: string; artboardRevision: number; width: number; height: number; projection: string }[] = []; const assets: Record<string, { file: string; mimeType: string }> = {};
  const preparationErrors = new Map<string, ItemResult>();
  const documents: Record<string, ArtboardDocumentV1> = {};
  const documentErrors = new Map<string, unknown>();
  // Canvas placement includes unselected boards and the geometry of boards whose
  // assets cannot be prepared. Read each frozen canonical document only once.
  for (const reference of references.filter(board => value.pdfLayout === 'canvas' || ids.includes(board.id))) {
    try { documents[reference.id] = ArtboardDocumentV1Schema.parse(JSON.parse(Buffer.from(await getObject(openTask(project, value.taskId), reference.object)).toString())); }
    catch (error) { documentErrors.set(reference.id, error); }
  }
  for (const id of ids) {
    const reference = references.find(board => board.id === id);
    if (!reference) throw new DesignCanvasError('ARTBOARD_NOT_FOUND', 'Selected artboard is not in this task');
    let document: ArtboardDocumentV1 | undefined;
    try {
      if (documentErrors.has(id)) throw documentErrors.get(id);
      document = documents[id]!;
      const html = await ensureArtboardProjection(project, value.taskId, id);
      if (html !== projectArtboard(document)) throw new DesignCanvasError('REVISION_CONFLICT', 'Task changed while preparing export; retry against the current revision');
      await writeFile(join(staging, `${id}.dc.html`), html, { mode: 0o600, flag: 'wx' });
      for (const match of html.matchAll(/\/assets\/([a-f0-9]{64})/g)) {
        const sha = match[1]!; if (assets[sha] || !projectionReferencesAsset(html, sha)) continue;
        const task = openTask(project, value.taskId); const mimeType = assetType((await inspectObject(task, sha)).head);
        if (mimeType === 'application/octet-stream') throw new DesignCanvasError('INVALID_ASSET', 'Export supports passive local images and WOFF fonts');
        const file = await open(join(staging, sha), constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
        try { for await (const chunk of streamObject(task, sha)) await file.writeFile(chunk); await file.sync(); } finally { await file.close(); }
        assets[sha] = { file: sha, mimeType };
      }
      artboards.push({ artboardId: id, artboardRevision: document.artboardRevision, width: document.width, height: document.height, projection: `${id}.dc.html` });
    } catch (error) {
      if (error instanceof DesignCanvasError && error.code === 'REVISION_CONFLICT') throw error;
      const scale = format === 'pdf' ? 2 : value.scale;
      const pixelSize = document && Number.isFinite(document.width * scale) && Number.isFinite(document.height * scale) ? { width: Math.ceil(document.width * scale), height: Math.ceil(document.height * scale) } : null;
      preparationErrors.set(id, { artboardId: id, taskRevision: manifest.taskRevision, artboardRevision: document?.artboardRevision ?? null, destination: join(outputDirectory, names.artifact(id)), logicalSize: document ? { width: document.width, height: document.height } : null, pixelSize, ok: false, error: { code: error instanceof DesignCanvasError ? error.code : 'PREPARATION_FAILED', message: error instanceof Error ? error.message : 'Cannot prepare artboard' } });
    }
  }
  if ((await readTask(project, value.taskId)).taskRevision !== manifest.taskRevision) throw new DesignCanvasError('REVISION_CONFLICT', 'Task changed while preparing export');
  return { manifest, ids, artboards, assets, preparationErrors, documents };
}
