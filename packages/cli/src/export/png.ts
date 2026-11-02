import { randomBytes } from 'node:crypto';
import { join } from 'node:path';
import { DesignCanvasError } from '@designcanvas/core';
import type { JsonValue, ProjectContext } from '@designcanvas/core';
import { prepareExport } from './prepare.js';
import type { ExportInput, ItemResult } from './prepare.js';
import { captureArtboard, closeExportTab, createExportTab } from './orca-capture.js';
import { startStagingServer } from './staging-server.js';
import { createExportStaging, sweepExportStaging } from './staging-area.js';
import { openPublisher } from './secure-publisher.js';

export interface ExportReport {
  schemaVersion: 1; taskId: string; taskRevision: number; format: 'png' | 'pdf'; scale: 1 | 2 | 3;
  results: ItemResult[]; manifest: string; rolledBack: boolean; manifestError?: { code: string; message: string };
}
function captureFailure(error: unknown) { return error instanceof DesignCanvasError ? { code: error.code, message: error.message } : { code: 'EXPORT_FAILED', message: 'Artboard export failed' }; }
function integrity(error: unknown): error is DesignCanvasError { return error instanceof DesignCanvasError && !!error.details && typeof error.details === 'object' && !Array.isArray(error.details) && error.details.aborted === true; }
export async function exportPng(project: ProjectContext, input: ExportInput): Promise<ExportReport> {
  await sweepExportStaging(); const area = await createExportStaging();
  let publisher: Awaited<ReturnType<typeof openPublisher>> | undefined;
  let server: Awaited<ReturnType<typeof startStagingServer>> | undefined; let pageId: string | undefined; let keepOwnership = false;
  try {
    const prepared = await prepareExport(project, input, 'png', area.root);
    publisher = await openPublisher({ canonicalRoot: project.dataRoot, outputDirectory: input.outputDirectory });
    const output = publisher; const results = new Map<string, ItemResult>(prepared.preparationErrors);
    const resultFor = (id: string): ItemResult => {
      const board = prepared.artboards.find(board => board.artboardId === id);
      return results.get(id) ?? { artboardId: id, taskRevision: prepared.manifest.taskRevision, artboardRevision: board?.artboardRevision ?? null, destination: join(output.path, `${id}.png`), logicalSize: board ? { width: board.width, height: board.height } : null, pixelSize: board && [board.width, board.height, board.width * input.scale, board.height * input.scale].every(value => Number.isSafeInteger(value) && value > 0) ? { width: board.width * input.scale, height: board.height * input.scale } : null, ok: false };
    };
    try {
      if (prepared.artboards.length) {
        server = await startStagingServer({ root: area.root, token: randomBytes(32).toString('base64url') });
        pageId = await createExportTab(project.root);
        await area.recordPage({ id: pageId, worktree: project.root, url: 'about:blank' });
        for (const board of prepared.artboards) {
          const result = resultFor(board.artboardId); results.set(board.artboardId, result);
          try {
            const pageUrl = `${server.prefix}/${board.projection}`;
            await area.recordPage({ id: pageId, worktree: project.root, url: pageUrl });
            const bytes = await captureArtboard({ pageId, worktree: project.root, pageUrl, width: board.width, height: board.height, scale: input.scale });
            await output.publish(`${board.artboardId}.png`, bytes); result.ok = true;
          } catch (error) { if (integrity(error)) throw error; result.error = captureFailure(error); }
        }
      }
      await output.finish();
      const report: ExportReport = { schemaVersion: 1, taskId: input.taskId, taskRevision: prepared.manifest.taskRevision, format: 'png', scale: input.scale, results: prepared.ids.map(id => ({ ...resultFor(id), destination: join(output.path, `${id}.png`) })), manifest: join(output.path, 'manifest.json'), rolledBack: false };
      try { await output.publish('manifest.json', Buffer.from(JSON.stringify(report, null, 2) + '\n')); }
      catch (error) { if (integrity(error)) throw error; report.manifestError = { code: 'MANIFEST_WRITE_FAILED', message: 'Export files were retained but the manifest could not be published' }; }
      await output.finish(); return report;
    } catch (error) {
      if (!integrity(error)) throw error;
      const outcome = error.details as { rolledBack: boolean; affectedDestinations: string[] };
      const failed = prepared.ids.map(id => ({ ...resultFor(id), ok: false, pixelSize: null, destination: outcome.affectedDestinations.find(path => path.endsWith(`/${id}.png`)) ?? '', error: captureFailure(error) }));
      throw new DesignCanvasError(error.code, error.message, { details: { schemaVersion: 1, taskId: input.taskId, taskRevision: prepared.manifest.taskRevision, format: 'png', results: failed, rolledBack: outcome.rolledBack, affectedDestinations: outcome.affectedDestinations } as unknown as JsonValue });
    }
  } finally {
    if (pageId) { try { await closeExportTab(pageId, project.root); } catch { keepOwnership = true; } }
    try { await server?.close(); } finally { await publisher?.close(); if (!keepOwnership) await area.close(); }
  }
}
