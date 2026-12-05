import { exportNames } from './naming.js';
import { finishExport, validateExportMetadata } from './metadata.js';
import { constants as bufferConstants } from 'node:buffer';
import { randomBytes } from 'node:crypto';
import { join } from 'node:path';
import { PDFDocument, clip, endPath, popGraphicsState, pushGraphicsState, rectangle } from 'pdf-lib';
import { DesignCanvasError } from '@designcanvas/core';
import type { JsonValue, ProjectContext } from '@designcanvas/core';
import { prepareExport, validateExportOptions } from './prepare.js';
import type { ExportInput, ItemResult } from './prepare.js';
import type { ExportReport } from './png.js';
import { captureArtboard, closeExportTab, createExportTab } from './orca-capture.js';
import { startStagingServer } from './staging-server.js';
import { createExportStaging, sweepExportStaging } from './staging-area.js';
import { openPublisher } from './secure-publisher.js';
import { exportFailure, publicationAborted, publishArtifacts } from './publish.js';

interface Size { width: number; height: number }
type PdfScale = 2 | 1 | 0.5 | 0.25;
interface PdfPage { png: Buffer; logicalSize: Size; pageSize: Size; captureScale?: PdfScale }
export function planPdfCapture(logicalSize: Size): { captureScale: PdfScale; viewport: Size; pixelSize: Size; pageSize: Size } {
  const { width, height } = logicalSize;
  if (![width, height].every(value => Number.isFinite(value) && value > 0 && Number.isSafeInteger(Math.ceil(value)))) throw new DesignCanvasError('INVALID_DIMENSIONS', 'PDF logical dimensions cannot be represented');
  const pageScale = Math.min(1, 14400 / width, 14400 / height);
  // The common proportional scale can round its limiting product one ULP
  // above 14400 (for example 16653 * (14400 / 16653)). Normalize only that
  // boundary roundoff; both metadata and serialized PDF retain the hard cap.
  const pageSize = { width: Math.min(14400, width * pageScale), height: Math.min(14400, height * pageScale) };
  for (const captureScale of [2, 1, 0.5, 0.25] as const) {
    // Orca requires integral viewport dimensions. Reciprocal-scale multiples
    // avoid depending on browser rounding when capturing below 1x.
    const quantum = captureScale < 1 ? 1 / captureScale : 1;
    const viewport = { width: Math.ceil(width / quantum) * quantum, height: Math.ceil(height / quantum) * quantum };
    const pixelSize = { width: viewport.width * captureScale, height: viewport.height * captureScale };
    if ([viewport.width, viewport.height, pixelSize.width, pixelSize.height].every(value => Number.isSafeInteger(value) && value > 0) && pixelSize.width * pixelSize.height <= 64_000_000) return { captureScale, viewport, pixelSize, pageSize };
  }
  throw new DesignCanvasError('EXPORT_TOO_LARGE', 'PDF capture exceeds the 64 million pixel budget at every supported scale');
}
export async function composePdf(pages: PdfPage[]): Promise<Buffer> {
  const document = await PDFDocument.create();
  for (const source of pages) {
    const { logicalSize, pageSize } = source;
    if (![logicalSize.width, logicalSize.height, pageSize.width, pageSize.height].every(value => Number.isFinite(value) && value > 0) || Math.max(pageSize.width, pageSize.height) > 14400) throw new DesignCanvasError('INVALID_DIMENSIONS', 'PDF page dimensions cannot be represented');
    const image = await document.embedPng(source.png);
    const page = document.addPage([pageSize.width, pageSize.height]);
    // Preserve capture PPI. Extra viewport edge pixels remain outside the page;
    // mapping them onto the logical rectangle would distort fractional boards.
    const width = source.captureScale === undefined ? pageSize.width : image.width / source.captureScale * (pageSize.width / logicalSize.width);
    const height = source.captureScale === undefined ? pageSize.height : image.height / source.captureScale * (pageSize.height / logicalSize.height);
    page.pushOperators(pushGraphicsState(), rectangle(0, 0, pageSize.width, pageSize.height), clip(), endPath());
    page.drawImage(image, { x: 0, y: pageSize.height - height, width, height });
    page.pushOperators(popGraphicsState());
  }
  return Buffer.from(await document.save());
}
export function exportPdf(project: ProjectContext, input: ExportInput & { includeManifest?: true | undefined }): Promise<ExportReport & { manifest: string }>;
export function exportPdf(project: ProjectContext, input: ExportInput): Promise<ExportReport>;
export async function exportPdf(project: ProjectContext, input: ExportInput): Promise<ExportReport> {
  validateExportOptions(input);
  const names = exportNames('pdf', input);
  await sweepExportStaging(); const area = await createExportStaging();
  let publisher: Awaited<ReturnType<typeof openPublisher>> | undefined;
  let server: Awaited<ReturnType<typeof startStagingServer>> | undefined; let pageId: string | undefined; let keepOwnership = false;
  try {
    const prepared = await prepareExport(project, input, 'pdf', area.root);
    // A PDF combines all successful boards. Its inherent Buffer limit is not
    // the single-screenshot 256 MiB PNG policy or an aggregate batch quota.
    publisher = await openPublisher({ canonicalRoot: project.dataRoot, outputDirectory: input.outputDirectory, overwrite: input.overwrite === true, maximumFileBytes: bufferConstants.MAX_LENGTH });
    const output = publisher; const results = new Map<string, ItemResult>(prepared.preparationErrors); const pages: PdfPage[] = [];
    const resultFor = (id: string): ItemResult => {
      const board = prepared.artboards.find(board => board.artboardId === id);
      return results.get(id) ?? { artboardId: id, taskRevision: prepared.manifest.taskRevision, artboardRevision: board?.artboardRevision ?? null, destination: join(output.path, names.artifact('')), logicalSize: board ? { width: board.width, height: board.height } : null, pixelSize: null, ok: false };
    };
    try {
      const artifacts = [...new Set(prepared.ids.map(id => names.artifact(id)))];
      const conflicts = await output.inspect(input.includeManifest === false ? artifacts : [...artifacts, names.manifest]);
      if (input.includeManifest !== false && input.overwrite && conflicts.includes(names.manifest)) await validateExportMetadata(output, names.manifest, artifacts, 'pdf');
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
            const capture = planPdfCapture({ width: board.width, height: board.height });
            result.captureScale = capture.captureScale; result.pixelSize = capture.pixelSize; result.pageSize = capture.pageSize;
            const pageUrl = `${server.prefix}/${board.projection}`;
            const png = await captureArtboard({ beforeNavigate: url => area.recordPage({ id: pageId!, worktree: project.root, url }), pageId, worktree: project.root, pageUrl, ...capture.viewport, scale: capture.captureScale });
            pages.push({ png, logicalSize: result.logicalSize!, pageSize: capture.pageSize, captureScale: capture.captureScale }); result.ok = true;
          } catch (error) { if (publicationAborted(error)) throw error; result.error = exportFailure(error); }
        }
      }
      if (pages.length) {
        try {
          await publishArtifacts(output, [{ name: names.artifact(''), bytes: await composePdf(pages) }]);
        }
        catch (error) {
          if (publicationAborted(error)) throw error;
          if (error instanceof DesignCanvasError && error.code === 'DESTINATION_EXISTS' && !conflicts.includes(names.artifact(''))) conflicts.push(names.artifact(''));
          for (const result of results.values()) if (result.ok) { result.ok = false; result.error = exportFailure(error); }
        }
      }
      await output.finish();
      const report: ExportReport = { schemaVersion: 1, taskId: input.taskId, taskRevision: prepared.manifest.taskRevision, format: 'pdf', scale: 2, results: prepared.ids.map(id => ({ ...resultFor(id), destination: join(output.path, names.artifact('')) })), ...(input.includeManifest === false ? {} : { manifest: join(output.path, names.manifest) }), rolledBack: false, ...(conflicts.length ? { conflicts } : {}) };
      return await finishExport(output, report, names.manifest, input.overwrite === true, conflicts);
    } catch (error) {
      if (!publicationAborted(error)) throw error;
      const outcome = error.details as { rolledBack: boolean; affectedDestinations: string[] };
      const failed = prepared.ids.map(id => { const result = resultFor(id); return { ...result, ok: false, pixelSize: result.error ? result.pixelSize : null, destination: outcome.affectedDestinations.find(path => path.endsWith('/' + names.artifact(''))) ?? (input.overwrite ? join(output.path, names.artifact('')) : ''), error: result.error ?? exportFailure(error) }; });
      throw new DesignCanvasError(error.code, error.message, { details: { schemaVersion: 1, taskId: input.taskId, taskRevision: prepared.manifest.taskRevision, format: 'pdf', scale: 2, results: failed, rolledBack: outcome.rolledBack, affectedDestinations: outcome.affectedDestinations } as unknown as JsonValue });
    }
  } finally {
    if (pageId) { try { await closeExportTab(pageId, project.root); } catch { keepOwnership = true; } }
    try { await server?.close(); } finally { await publisher?.close(); if (!keepOwnership) await area.close(); }
  }
}
