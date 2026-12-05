import { join } from 'node:path';
import { DesignCanvasError, UuidSchema } from '@designcanvas/core';
import type { openPublisher } from './secure-publisher.js';
import type { ExportReport } from './png.js';
import { publicationAborted } from './publish.js';

type Output = Awaited<ReturnType<typeof openPublisher>>;
const object = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);
const revision = (value: unknown) => Number.isSafeInteger(value) && Number(value) >= 0;
const size = (value: unknown) => value === null || object(value) && typeof value.width === 'number' && Number.isFinite(value.width) && value.width > 0 && typeof value.height === 'number' && Number.isFinite(value.height) && value.height > 0;
/** Only the held sidecar for this exact export set grants metadata replacement. */
export async function validateExportMetadata(output: Output, name: string, artifacts: string[], format: 'pdf' | 'png'): Promise<void> {
  try {
    const value: unknown = JSON.parse((await output.readInspected(name, 1024 * 1024)).toString('utf8'));
    const destinations = new Set(artifacts.map(name => join(output.path, name)));
    if (!object(value) || value.schemaVersion !== 1 || value.format !== format || !UuidSchema.safeParse(value.taskId).success || !revision(value.taskRevision) || typeof value.scale !== 'number' || ![1, 2, 3].includes(value.scale) || typeof value.rolledBack !== 'boolean' || value.manifest !== join(output.path, name) || !Array.isArray(value.results) || !value.results.length || value.results.length > 30) throw new Error();
    const seen = new Set<string>();
    for (const row of value.results) {
      if (!object(row) || !UuidSchema.safeParse(row.artboardId).success || seen.has(String(row.artboardId)) || row.taskRevision !== value.taskRevision || !(row.artboardRevision === null || revision(row.artboardRevision)) || typeof row.destination !== 'string' || !destinations.has(row.destination) || !size(row.logicalSize) || !size(row.pixelSize) || typeof row.ok !== 'boolean' || row.error !== undefined && (!object(row.error) || typeof row.error.code !== 'string' || typeof row.error.message !== 'string')) throw new Error();
      seen.add(String(row.artboardId));
    }
  } catch (error) {
    if (publicationAborted(error)) throw error;
    throw new DesignCanvasError('EXPORT_METADATA_CONFLICT', 'Existing metadata does not describe this export; choose Save As');
  }
}
/** Replacement keeps the artifact/metadata bundle reversible until this point. */
export async function finishExport(output: Output, report: ExportReport, name: string, overwrite: boolean, existing: string[]): Promise<ExportReport> {
  if (report.manifest !== undefined) {
    if (overwrite && !report.results.some(row => row.ok) && existing.includes(name)) {
      report.manifestError = { code: 'MANIFEST_RETAINED', message: 'Existing metadata was retained because no new artifacts were exported' };
    } else {
      try { await output.publish(name, Buffer.from(JSON.stringify(report, null, 2) + '\n')); }
      catch (error) {
        if (publicationAborted(error)) throw error;
        if (overwrite) throw await output.abort(new DesignCanvasError('MANIFEST_WRITE_FAILED', 'Export metadata could not be published; replacement was aborted'));
        report.manifestError = { code: 'MANIFEST_WRITE_FAILED', message: 'Export files were retained but the manifest could not be published' };
        if (error instanceof DesignCanvasError && error.code === 'DESTINATION_EXISTS') report.conflicts = [...new Set([...(report.conflicts ?? []), name])];
      }
    }
  }
  try { await output.finalize(); }
  catch (error) {
    if (!(error instanceof DesignCanvasError) || error.code !== 'CLEANUP_FAILED') throw error;
    report.cleanupError = { code: error.code, message: error.message };
    report.affectedDestinations = (error.details as { affectedDestinations: string[] }).affectedDestinations;
  }
  return report;
}
