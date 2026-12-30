import { executeOffline } from '../../../cli/src/offline-client.js';
import { DesignCanvasError } from '@designcanvas/core';
import type { ProjectContext } from '@designcanvas/core';
import type { CommandContext } from '../../../cli/src/commands/index.js';
export async function executeCommand(project: ProjectContext, body: unknown, authorizedTask?: string, context?: CommandContext): Promise<unknown> {
  if (!body || typeof body !== 'object' || !('command' in body) || typeof body.command !== 'string' || !('input' in body) || Object.keys(body).some(key => key !== 'command' && key !== 'input')) throw new DesignCanvasError('INVALID_INPUT', 'Expected command and input');
  if (['open', 'status', 'stop', 'doctor'].includes(body.command)) throw new DesignCanvasError('UNKNOWN_COMMAND', 'Lifecycle and diagnostic commands are CLI-only');
  if (authorizedTask !== undefined && body.command === 'feedback show') throw new DesignCanvasError('FORBIDDEN', 'Read saved feedback through the local CLI');
  if (authorizedTask !== undefined && (!body.input || typeof body.input !== 'object' || !('taskId' in body.input) || body.input.taskId !== authorizedTask)) throw new DesignCanvasError('FORBIDDEN', 'Command is outside this browser task');
  return executeOffline(body.command, body.input, project.root, { runtimeRoot: project.runtimeRoot }, context);
}
