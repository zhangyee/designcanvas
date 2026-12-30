import { DesignCanvasError, UuidSchema, type TaskReadView } from '@designcanvas/core';
import { CommandInput, OpenInput } from './commands/schema.js';
import { emptyTasks } from './human-output.js';
import { parseInput, withTaskArgument, type Arguments } from './io.js';
import { executeOffline } from './offline-client.js';
import { interactiveTerminal, pickTask } from './task-picker.js';

/** CLI prefixes resolve locally; JSON task input and the bare human picker stay strict. */
export async function resolveOpenInput(args: Arguments, input: unknown): Promise<unknown | null> {
  if (args.taskId !== undefined) {
    let tasks: TaskReadView[] | undefined;
    const resolveTaskId = async (selector: string): Promise<string> => {
      if (UuidSchema.safeParse(selector).success) return selector;
      tasks ??= await executeOffline('task list', { schemaVersion: 1 }, args.projectRoot) as TaskReadView[];
      const matches = tasks.filter(task => task.taskId.toLowerCase().startsWith(selector.toLowerCase()));
      if (!matches.length) throw new DesignCanvasError('TASK_NOT_FOUND', 'No task matches this short ID in this project. Run designcanvas-cli task list and copy an ID.');
      if (matches.length > 1) throw new DesignCanvasError('TASK_ID_AMBIGUOUS', 'Task ID is ambiguous in this project. Use a longer prefix or full UUID from designcanvas-cli task list --json.');
      return matches[0]!.taskId;
    };
    const taskId = await resolveTaskId(args.taskId);
    if (args.openFlagTaskId !== undefined && await resolveTaskId(args.openFlagTaskId) !== taskId) {
      throw new DesignCanvasError('INVALID_ARGUMENTS', 'open task ID and --task must identify the same task UUID.');
    }
    const selected = withTaskArgument(input, taskId);
    parseInput(OpenInput, selected);
    if (tasks !== undefined) await executeOffline('task show', { schemaVersion: 1, taskId }, args.projectRoot);
    return selected;
  }
  if (args.input !== undefined) {
    parseInput(OpenInput, input);
    return input;
  }
  parseInput(CommandInput, input);
  if (args.json || !interactiveTerminal(process.stdin, process.stdout, process.env)) {
    try { parseInput(OpenInput, input); }
    catch (error) {
      if (error instanceof DesignCanvasError) throw new DesignCanvasError(error.code, 'A task UUID is required. Use designcanvas-cli open --task <task-uuid> (find UUIDs with task list --json; use /design to prepare a project).', { retryable: error.retryable, ...(error.details === undefined ? {} : { details: error.details }) });
      throw error;
    }
  }
  const tasks = await executeOffline('task list', input, args.projectRoot) as TaskReadView[];
  if (!tasks.length) { process.stdout.write(emptyTasks); return null; }
  const taskId = await pickTask(tasks);
  if (taskId === null) { process.stdout.write('Cancelled.\n'); return null; }
  const selected = withTaskArgument(input, taskId);
  await executeOffline('task show', selected, args.projectRoot);
  return selected;
}
