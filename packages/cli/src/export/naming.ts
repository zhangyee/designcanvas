import { DesignCanvasError } from '@designcanvas/core';
import type { ExportInput } from './prepare.js';

/** Resolve names once for publication, errors and sidecar association. */
export function exportNames(format: 'pdf' | 'png', input: Pick<ExportInput, 'exportName' | 'overwrite'>) {
  if (input.overwrite !== undefined && typeof input.overwrite !== 'boolean') throw new DesignCanvasError('INVALID_INPUT', 'overwrite must be a boolean');
  let stem = input.exportName;
  if (stem !== undefined) {
    if (typeof stem !== 'string' || !stem.trim() || stem !== stem.trim() || Buffer.byteLength(stem, 'utf8') > 200 || /[\\/\x00-\x1f\x7f-\x9f]/u.test(stem) || /^\.+$/.test(stem)) throw new DesignCanvasError('INVALID_INPUT', 'exportName must be a trimmed filename stem of at most 200 UTF-8 bytes without separators or control characters');
    if (format === 'pdf' && stem.toLowerCase() === 'export') stem = undefined;
  }
  return {
    artifact: (id: string) => format === 'pdf' ? `${stem ?? 'export'}.pdf` : `${stem === undefined ? '' : stem + '-'}${id}.png`,
    manifest: stem === undefined ? 'manifest.json' : `${stem}.${format}.manifest.json`,
  };
}
