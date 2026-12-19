import { join } from 'node:path';
import { DesignCanvasError, openProject, readPrivateFile } from '@designcanvas/core';
import { commands } from './commands/index.js';
import type { CommandContext } from './commands/index.js';
import type { ProjectOptions } from '@designcanvas/core';

export async function executeOffline(command: string, input: unknown, projectRoot: string, options: ProjectOptions = {}, context?: CommandContext): Promise<unknown> {
  const handler = Object.hasOwn(commands, command) ? commands[command] : undefined;
  if (!handler) throw new DesignCanvasError('UNKNOWN_COMMAND', 'Unknown DesignCanvas command. Run designcanvas-cli --help for available commands.');
  let project;
  try { project = openProject(projectRoot, options); }
  catch { throw new DesignCanvasError('INVALID_PROJECT', 'Project root must be an existing directory'); }
  if (!['init', 'project ensure', 'doctor'].includes(command) && !command.startsWith('skill ')) {
    let metadata: unknown;
    try { metadata = JSON.parse((await readPrivateFile(project, join(project.dataRoot, 'project.json'))).toString()); }
    catch (error) {
      if (error instanceof DesignCanvasError) throw error;
      throw new DesignCanvasError('PROJECT_NOT_INITIALIZED', 'Run designcanvas-cli init in this project first');
    }
    if (!metadata || typeof metadata !== 'object' || !('root' in metadata) || metadata.root !== project.root || !('projectHash' in metadata) || metadata.projectHash !== project.projectHash || !('schemaVersion' in metadata) || metadata.schemaVersion !== 1) throw new DesignCanvasError('INVALID_PROJECT', 'Project metadata does not match this project');
  }
  return handler.execute(project, input, context);
}
