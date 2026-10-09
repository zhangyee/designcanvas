import { applyTransaction, BriefV1Schema, getObject, openTask, readTask } from '@designcanvas/core';
import { parseInput } from '../io.js';
import { RevisionInput, TaskInput } from './schema.js';
import type { Command } from './index.js';

export const briefCommands: Record<string, Command> = {
  'brief set': { async execute(project, input) { const { taskId, baseTaskRevision, brief } = parseInput(RevisionInput.extend({ brief: BriefV1Schema }), input); return applyTransaction(project, { schemaVersion: 1, taskId, baseTaskRevision, operations: [{ type: 'brief.set', brief }] }); } },
  'brief show': { async execute(project, input) {
    const { taskId } = parseInput(TaskInput, input); const manifest = await readTask(project, taskId);
    return manifest.briefObject === null ? null : BriefV1Schema.parse(JSON.parse(Buffer.from(await getObject(openTask(project, taskId), manifest.briefObject)).toString()));
  } },
};
