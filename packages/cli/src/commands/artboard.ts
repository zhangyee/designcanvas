import { z } from 'zod';
import { applyTransaction, ArtboardDocumentV1Schema, DesignCanvasError, ensureArtboardProjection, importArtboardHtml, readTask, UuidSchema } from '@designcanvas/core';
import type { ArtboardDocumentV1, JsonValue } from '@designcanvas/core';
import { successEnvelope, toEnvelope } from '../envelope.js';
import { parseInput } from '../io.js';
import { Name, RevisionInput, TaskInput } from './schema.js';
import type { Command } from './index.js';

const HtmlArtboard = z.object({ id: UuidSchema.optional(), name: Name, semanticSlot: Name, width: z.number().finite().positive(), height: z.number().finite().positive(), html: z.string() }).strict();
const ArtboardInput = z.union([ArtboardDocumentV1Schema, HtmlArtboard]);
function document(input: unknown): ArtboardDocumentV1 {
  const value = parseInput(ArtboardInput, input);
  return 'html' in value ? importArtboardHtml({ name: value.name, semanticSlot: value.semanticSlot, width: value.width, height: value.height, html: value.html, ...(value.id === undefined ? {} : { id: value.id }) }) : value;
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
        const artboard = document(item);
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
    const value = parseInput(RevisionInput.extend({ artboard: ArtboardInput }), input); const artboard = document(value.artboard);
    if ('html' in value.artboard && value.artboard.id === undefined) throw new DesignCanvasError('INVALID_INPUT', 'Replacement requires the existing artboard ID');
    return applyTransaction(project, { schemaVersion: 1, taskId: value.taskId, baseTaskRevision: value.baseTaskRevision, operations: [{ type: 'artboard.replace', artboard }] });
  } },
  'artboard export-html': { async execute(project, input) { const { taskId, artboardId } = parseInput(TaskInput.extend({ artboardId: UuidSchema }), input); return { artboardId, html: await ensureArtboardProjection(project, taskId, artboardId) }; } },
};
