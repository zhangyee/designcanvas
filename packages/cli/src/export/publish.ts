import { join } from 'node:path';
import { DesignCanvasError } from '@designcanvas/core';
import type { openPublisher } from './secure-publisher.js';

export function exportFailure(error: unknown) {
  return error instanceof DesignCanvasError ? { code: error.code, message: error.message } : { code: 'EXPORT_FAILED', message: 'Artboard export failed' };
}
export function publicationAborted(error: unknown): error is DesignCanvasError {
  return error instanceof DesignCanvasError && !!error.details && typeof error.details === 'object' && !Array.isArray(error.details) && error.details.aborted === true;
}
/** Byte sources and basenames only: all filesystem authority stays with the held publisher. */
export async function publishArtifacts(output: Awaited<ReturnType<typeof openPublisher>>, files: { name: string; bytes: Buffer }[]): Promise<{ published: string[]; rolledBack: boolean; affectedDestinations: string[] }> {
  const published: string[] = [];
  try {
    for (const file of files) { await output.publish(file.name, file.bytes); published.push(join(output.path, file.name)); }
    await output.finish();
    return { published, rolledBack: false, affectedDestinations: [] };
  } catch (error) {
    // A failed first link leaves no artifacts to roll back, and the held
    // publisher can still write a failure manifest after an ordinary conflict.
    if (publicationAborted(error) || !published.length) throw error;
    throw await output.abort(new DesignCanvasError('PUBLISH_FAILED', 'Export artifact publication failed'));
  }
}
