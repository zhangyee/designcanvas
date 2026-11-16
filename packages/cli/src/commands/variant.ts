import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { applyTransaction, ArtboardDocumentV1Schema, DesignCanvasError, readTask, UuidSchema } from '@designcanvas/core';
import { parseInput } from '../io.js';
import { Name, RevisionInput, TaskInput } from './schema.js';
import type { Command } from './index.js';

export const variantCommands: Record<string, Command> = {
  'variant rename': { async execute(project, input) {
    const { taskId, baseTaskRevision, variantId, name } = parseInput(RevisionInput.extend({ variantId: UuidSchema, name: Name }), input);
    return applyTransaction(project, { schemaVersion: 1, taskId, baseTaskRevision, operations: [{ type: 'variant.rename', variantId, name }] });
  } },
  'variant delete': { async execute(project, input) {
    const { taskId, baseTaskRevision, variantId } = parseInput(RevisionInput.extend({ variantId: UuidSchema }), input);
    return applyTransaction(project, { schemaVersion: 1, taskId, baseTaskRevision, operations: [{ type: 'variant.delete', variantId }] });
  } },
  'variant create': { async execute(project, input) {
    const value = parseInput(RevisionInput.extend({ variantId: UuidSchema.optional(), name: Name.optional(), artboards: z.array(ArtboardDocumentV1Schema).default([]) }), input);
    const variantId = value.variantId ?? randomUUID();
    const commit = await applyTransaction(project, { schemaVersion: 1, taskId: value.taskId, baseTaskRevision: value.baseTaskRevision, operations: [{ type: 'variant.create', variantId, artboards: value.artboards, ...(value.name === undefined ? {} : { name: value.name }) }] });
    const created = commit.createdVariants?.find(variant => variant.id === variantId);
    if (!created) throw new DesignCanvasError('INTERNAL_ERROR', 'Committed variant result is missing');
    return created;
  } },
  'variant list': { async execute(project, input) { return (await readTask(project, parseInput(TaskInput, input).taskId)).variants; } },
};
