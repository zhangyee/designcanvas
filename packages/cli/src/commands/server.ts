import { getRuntime, stopServer } from '../../../server/src/index.js';
import { ensureServer, internalRequest } from '../server-client.js';
import { parseInput } from '../io.js';
import { CommandInput, TaskInput } from './schema.js';
import type { Command } from './index.js';
export const serverCommands: Record<string, Command> = {
  open: { async execute(project, input) { const { taskId } = parseInput(TaskInput, input); await ensureServer(project); const response = await internalRequest(project, '/internal/open', { taskId }); const result: unknown = await response.json(); if (!response.ok) throw new Error('Could not issue browser token'); return result; } },
  status: { async execute(project, input) { parseInput(CommandInput, input); const runtime = await getRuntime(project); return { running: runtime !== null, runtime }; } },
  stop: { async execute(project, input) { parseInput(CommandInput, input); await stopServer(project); return { stopped: true }; } },
};
