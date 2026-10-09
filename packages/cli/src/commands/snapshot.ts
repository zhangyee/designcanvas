import { createSnapshot, listSnapshots, restoreSnapshot, UuidSchema } from '@designcanvas/core';
import { parseInput } from '../io.js';
import { Name, RevisionInput, TaskInput } from './schema.js';
import type { Command } from './index.js';

export const snapshotCommands: Record<string, Command> = {
  'snapshot create': { async execute(project, input) { const { taskId, name, baseTaskRevision } = parseInput(RevisionInput.extend({ name: Name }), input); return createSnapshot(project, taskId, name, baseTaskRevision); } },
  'snapshot list': { async execute(project, input) { return listSnapshots(project, parseInput(TaskInput, input).taskId); } },
  'snapshot restore': { async execute(project, input) { const { taskId, snapshotId, baseTaskRevision } = parseInput(RevisionInput.extend({ snapshotId: UuidSchema }), input); return restoreSnapshot(project, taskId, snapshotId, baseTaskRevision); } },
};
