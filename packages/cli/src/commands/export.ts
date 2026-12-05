import { isAbsolute } from 'node:path';
import { z } from 'zod';
import { DesignCanvasError, UuidSchema } from '@designcanvas/core';
import type { JsonValue, ProjectContext } from '@designcanvas/core';
import { exportPng } from '../export/png.js';
import { exportPdf } from '../export/pdf.js';
import { parseInput } from '../io.js';
import { TaskInput } from './schema.js';
import type { Command } from './index.js';

const Input = TaskInput.extend({ artboardIds: z.array(UuidSchema).min(1).max(30).refine(ids => new Set(ids).size === ids.length).optional(), outputDirectory: z.string().min(1), exportName: z.string().optional(), overwrite: z.boolean().optional(), pdfLayout: z.enum(['pages', 'canvas']).optional(), canvasPresentation: z.object({ theme: z.enum(['dark', 'light', 'warm']), zoom: z.number().finite().min(.1).max(8) }).strict().optional(), includeManifest: z.boolean().optional(), scale: z.union([z.literal(1), z.literal(2), z.literal(3)]).default(1) });
async function exportDesign(project: ProjectContext, input: unknown, format: 'png' | 'pdf') {
  const value = parseInput(Input, input);
  if (!isAbsolute(value.outputDirectory)) throw new DesignCanvasError('INVALID_INPUT', 'Export outputDirectory must be absolute');
  const report = await (format === 'png' ? exportPng(project, value) : exportPdf(project, value));
  if (report.cleanupError) throw new DesignCanvasError('CLEANUP_FAILED', report.cleanupError.message, { details: report as unknown as JsonValue });
  if (report.manifestError || report.results.some(result => !result.ok)) throw new DesignCanvasError('PARTIAL_FAILURE', 'Some export outputs could not be written; successful files were retained', { details: report as unknown as JsonValue });
  return report;
}

export const exportCommands: Record<string, Command> = {
  'export png': { execute: (project, input) => exportDesign(project, input, 'png') },
  'export pdf': { execute: (project, input) => exportDesign(project, input, 'pdf') },
};
