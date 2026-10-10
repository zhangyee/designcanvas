import { createTask, listTasks, readTaskView, renameTask, restoreTask, trashTask } from '@designcanvas/core';
import { parseInput } from '../io.js';
import { CommandInput, Name, RevisionInput, TaskInput } from './schema.js';
import type { Command } from './index.js';

export const taskCommands: Record<string, Command> = {
  'task create': { async execute(project, input) { return createTask(project, parseInput(CommandInput.extend({ name: Name }), input)); } },
  'task list': { async execute(project, input) { parseInput(CommandInput, input); return listTasks(project); } },
  'task show': { async execute(project, input) { return readTaskView(project, parseInput(TaskInput, input).taskId); } },
  'task rename': { async execute(project, input) { const value = parseInput(RevisionInput.extend({ name: Name }), input); return renameTask(project, value.taskId, value.name, value.baseTaskRevision); } },
  'task delete': { async execute(project, input) { const { taskId } = parseInput(TaskInput, input); await trashTask(project, taskId); return { taskId, deleted: true }; } },
  'task restore': { async execute(project, input) { return restoreTask(project, parseInput(TaskInput, input).taskId); } },
};
