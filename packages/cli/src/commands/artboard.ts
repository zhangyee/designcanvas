import { z } from 'zod';
import { applyTransaction, ArtboardDocumentV1Schema, DesignCanvasError, ensureArtboardProjection, importArtboardHtml, readTask, UuidSchema } from '@designcanvas/core';
import type { ArtboardDocumentV1, JsonValue } from '@designcanvas/core';
import { successEnvelope, toEnvelope } from '../envelope.js';
import { parseInput } from '../io.js';
import { Name, RevisionInput, TaskInput } from './schema.js';
import type { Command } from './index.js';

export const HtmlArtboard = z.object({
  id: UuidSchema.optional(),
  name: Name,
  semanticSlot: Name,
  width: z.number().finite().positive(),
  height: z.number().finite().positive(),
  html: z.string(),
  canvasGroup: z.string().trim().min(1).optional(),
}).strict();
const ArtboardInput = z.union([ArtboardDocumentV1Schema, HtmlArtboard]);
export function artboardDocument(value: z.infer<typeof ArtboardInput>): ArtboardDocumentV1 {
  if (!('html' in value)) return value;
  const { id, name, semanticSlot, width, height, html, canvasGroup } = value;
  const artboard = importArtboardHtml({ name, semanticSlot, width, height, html, ...(id === undefined ? {} : { id }) });
  if (canvasGroup !== undefined) artboard.projectData.dcCanvas = { group: canvasGroup };
  return artboard;
}

export const artboardCommands: Record<string, Command> = {
  'artboard create': { async execute(project, input) {
    // Validate the envelope first; validate each independent item just before its transaction.
    const value = parseInput(RevisionInput.extend({ variantId: UuidSchema, artboards: z.array(z.unknown()).min(1) }), input);
    // A future task is read-only, not a batch of independent item failures.
    // Refuse it before preparing any artboard; per-item semantics remain V1-only.
    await readTask(project, value.taskId);
    let revision = value.baseTaskRevision;
    const results = [];
    for (const item of value.artboards) {
      try {
        const artboard = artboardDocument(parseInput(ArtboardInput, item));
        const commit = await applyTransaction(project, { schemaVersion: 1, taskId: value.taskId, baseTaskRevision: revision, operations: [{ type: 'artboard.create', variantId: value.variantId, artboard }] });
        revision = commit.revision;
        results.push(successEnvelope({ artboardId: artboard.id, name: artboard.name, revision }));
      } catch (error) { results.push(toEnvelope(error)); }
    }
    if (results.some(result => !result.ok)) throw new DesignCanvasError('PARTIAL_FAILURE', 'One or more artboards could not be created; successful items were retained', { details: { taskId: value.taskId, revision, results } as unknown as JsonValue });
    return { taskId: value.taskId, revision, results };
  } },
  'artboard list': { async execute(project, input) {
    const value = parseInput(TaskInput.extend({ variantId: UuidSchema.optional() }), input); const manifest = await readTask(project, value.taskId);
    if (value.variantId !== undefined && !manifest.variants.some(variant => variant.id === value.variantId)) throw new DesignCanvasError('VARIANT_NOT_FOUND', 'Variant does not exist');
    return manifest.variants.filter(variant => value.variantId === undefined || variant.id === value.variantId).flatMap(variant => variant.artboards.map(artboard => ({ ...artboard, variantId: variant.id, variantNumber: variant.number })));
  } },
  'artboard replace': { async execute(project, input) {
    const { taskId, baseTaskRevision, artboard: source } = parseInput(RevisionInput.extend({ artboard: ArtboardInput }), input);
    const artboard = artboardDocument(source);
    const html = 'html' in source;
    if (html && source.id === undefined) throw new DesignCanvasError('INVALID_INPUT', 'Replacement requires the existing artboard ID');
    return applyTransaction(project, { schemaVersion: 1, taskId, baseTaskRevision, operations: [{ type: 'artboard.replace', artboard }] }, { preserveCanvasMetadataOnReplace: html });
  } },
  'artboard export-html': { async execute(project, input) { const { taskId, artboardId } = parseInput(TaskInput.extend({ artboardId: UuidSchema }), input); return { artboardId, html: await ensureArtboardProjection(project, taskId, artboardId) }; } },
};
