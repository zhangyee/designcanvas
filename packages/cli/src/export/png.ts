import { exportNames } from './naming.js';
import { finishExport, validateExportMetadata } from './metadata.js';
import { randomBytes } from 'node:crypto';
import { join } from 'node:path';
import { DesignCanvasError } from '@designcanvas/core';
import type { JsonValue, ProjectContext } from '@designcanvas/core';
import { prepareExport, validateExportOptions } from './prepare.js';
import type { ExportInput, ItemResult } from './prepare.js';
import { captureArtboard, closeExportTab, createExportTab } from './orca-capture.js';
import { startStagingServer } from './staging-server.js';
import { createExportStaging, sweepExportStaging } from './staging-area.js';
import { openPublisher } from './secure-publisher.js';

export interface ExportReport {
  schemaVersion: 1; taskId: string; taskRevision: number; format: 'png' | 'pdf'; scale: 1 | 2 | 3;
  conflicts?: string[]; cleanupError?: { code: string; message: string }; affectedDestinations?: string[];
  results: ItemResult[]; manifest?: string; pageCount?: number; pdfLayout?: 'pages' | 'canvas'; rolledBack: boolean; manifestError?: { code: string; message: string };
}
function captureFailure(error: unknown) { return error instanceof DesignCanvasError ? { code: error.code, message: error.message } : { code: 'EXPORT_FAILED', message: 'Artboard export failed' }; }
function integrity(error: unknown): error is DesignCanvasError { return error instanceof DesignCanvasError && !!error.details && typeof error.details === 'object' && !Array.isArray(error.details) && error.details.aborted === true; }
export function exportPng(project: ProjectContext, input: ExportInput & { includeManifest?: true | undefined }): Promise<ExportReport & { manifest: string }>;
export function exportPng(project: ProjectContext, input: ExportInput): Promise<ExportReport>;
export async function exportPng(project: ProjectContext, input: ExportInput): Promise<ExportReport> {
  validateExportOptions(input, 'png');
  const names = exportNames('png', input);
  await sweepExportStaging(); const area = await createExportStaging();
  let publisher: Awaited<ReturnType<typeof openPublisher>> | undefined;
  let server: Awaited<ReturnType<typeof startStagingServer>> | undefined; let pageId: string | undefined; let keepOwnership = false;
  try {
    const prepared = await prepareExport(project, input, 'png', area.root);
    publisher = await openPublisher({ canonicalRoot: project.dataRoot, outputDirectory: input.outputDirectory, overwrite: input.overwrite === true });
    const output = publisher; const results = new Map<string, ItemResult>(prepared.preparationErrors);
    const resultFor = (id: string): ItemResult => {
      const board = prepared.artboards.find(board => board.artboardId === id);
      return results.get(id) ?? { artboardId: id, taskRevision: prepared.manifest.taskRevision, artboardRevision: board?.artboardRevision ?? null, destination: join(output.path, names.artifact(id)), logicalSize: board ? { width: board.width, height: board.height } : null, pixelSize: board && [board.width, board.height, board.width * input.scale, board.height * input.scale].every(value => Number.isSafeInteger(value) && value > 0) ? { width: board.width * input.scale, height: board.height * input.scale } : null, ok: false };
    };
    try {
      const artifacts = [...new Set(prepared.ids.map(id => names.artifact(id)))];
      const conflicts = await output.inspect(input.includeManifest === false ? artifacts : [...artifacts, names.manifest]);
      if (input.includeManifest !== false && input.overwrite && conflicts.includes(names.manifest)) await validateExportMetadata(output, names.manifest, artifacts, 'png');
      const capturable = prepared.artboards.filter(board => {
        if (input.overwrite || !conflicts.includes(names.artifact(board.artboardId))) return true;
        results.set(board.artboardId, { ...resultFor(board.artboardId), error: { code: 'DESTINATION_EXISTS', message: 'An export with this name already exists' } }); return false;
      });
      if (capturable.length) {
        server = await startStagingServer({ root: area.root, token: randomBytes(32).toString('base64url') });
        pageId = await createExportTab(project.root);
        await area.recordPage({ id: pageId, worktree: project.root, url: 'about:blank' });
        for (const board of capturable) {
          const result = resultFor(board.artboardId); results.set(board.artboardId, result);
          try {
            const pageUrl = `${server.prefix}/${board.projection}`;
            const bytes = await captureArtboard({ beforeNavigate: url => area.recordPage({ id: pageId!, worktree: project.root, url }), pageId, worktree: project.root, pageUrl, width: board.width, height: board.height, scale: input.scale });
            await output.publish(names.artifact(board.artboardId), bytes); result.ok = true;
          } catch (error) { if (integrity(error)) throw error; result.error = captureFailure(error); if (error instanceof DesignCanvasError && error.code === 'DESTINATION_EXISTS') conflicts.push(names.artifact(board.artboardId)); }
        }
      }
      await output.finish();
      const report: ExportReport = { schemaVersion: 1, taskId: input.taskId, taskRevision: prepared.manifest.taskRevision, format: 'png', scale: input.scale, results: prepared.ids.map(id => ({ ...resultFor(id), destination: join(output.path, names.artifact(id)) })), ...(input.includeManifest === false ? {} : { manifest: join(output.path, names.manifest) }), rolledBack: false, ...(conflicts.length ? { conflicts } : {}) };
      return await finishExport(output, report, names.manifest, input.overwrite === true, conflicts);
    } catch (error) {
      if (!integrity(error)) throw error;
      const outcome = error.details as { rolledBack: boolean; affectedDestinations: string[] };
      const failed = prepared.ids.map(id => ({ ...resultFor(id), ok: false, pixelSize: null, destination: outcome.affectedDestinations.find(path => path.endsWith(`/${names.artifact(id)}`)) ?? (input.overwrite ? join(output.path, names.artifact(id)) : ''), error: captureFailure(error) }));
      throw new DesignCanvasError(error.code, error.message, { details: { schemaVersion: 1, taskId: input.taskId, taskRevision: prepared.manifest.taskRevision, format: 'png', results: failed, rolledBack: outcome.rolledBack, affectedDestinations: outcome.affectedDestinations } as unknown as JsonValue });
    }
  } finally {
    if (pageId) { try { await closeExportTab(pageId, project.root); } catch { keepOwnership = true; } }
    try { await server?.close(); } finally { await publisher?.close(); if (!keepOwnership) await area.close(); }
  }
}
