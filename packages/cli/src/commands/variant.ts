import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { applyTransaction, ArtboardDocumentV1Schema, readTask, UuidSchema } from '@designcanvas/core';
import { parseInput } from '../io.js';
import { Name, RevisionInput, TaskInput } from './schema.js';
import type { Command } from './index.js';

export const variantCommands: Record<string, Command> = {
  'variant create': { async execute(project, input) {
    const value = parseInput(RevisionInput.extend({ variantId: UuidSchema.optional(), name: Name.optional(), artboards: z.array(ArtboardDocumentV1Schema).default([]) }), input);
    const variantId = value.variantId ?? randomUUID();
    await applyTransaction(project, { schemaVersion: 1, taskId: value.taskId, baseTaskRevision: value.baseTaskRevision, operations: [{ type: 'variant.create', variantId, artboards: value.artboards, ...(value.name === undefined ? {} : { name: value.name }) }] });
    return (await readTask(project, value.taskId)).variants.find(variant => variant.id === variantId)!;
  } },
  'variant list': { async execute(project, input) { return (await readTask(project, parseInput(TaskInput, input).taskId)).variants; } },
};
