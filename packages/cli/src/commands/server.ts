import { DesignCanvasError } from '@designcanvas/core';
import { getRuntime, stopServer } from '../../../server/src/index.js';
import { ensureServer, internalRequest } from '../server-client.js';
import { closeOrcaTabs, openInOrca } from '../hosts/orca.js';
import { pruneOpenSessions, takeOpenSessions, writeOpenSession } from '../hosts/open-sessions.js';
import type { OpenSession } from '../hosts/open-sessions.js';
import { parseInput } from '../io.js';
import { CommandInput, TaskInput } from './schema.js';
import type { Command } from './index.js';
export interface OpenResult { schemaVersion: 1; taskId: string; browserPageId: string; port: number; reused: boolean }
export interface StatusResult { schemaVersion: 1; running: boolean; port: number | null; tasks: OpenSession[] }
export const serverCommands: Record<string, Command> = {
  open: { async execute(project, input): Promise<OpenResult> {
    const { taskId } = parseInput(TaskInput, input);
    const runtime = await ensureServer(project);
    const response = await internalRequest(project, '/internal/open', { taskId }, runtime);
    if (!response.ok) throw new DesignCanvasError('OPEN_FAILED', 'Could not issue a Studio browser token');
    const result = await response.json() as { url?: unknown };
    if (typeof result?.url !== 'string') throw new DesignCanvasError('OPEN_FAILED', 'Local service returned an invalid Studio token response');
    const opened = await openInOrca({ url: result.url, worktree: project.root, port: runtime.port });
    await writeOpenSession(project, { taskId, browserPageId: opened.browserPageId, port: runtime.port, openedAt: new Date().toISOString() });
    return { schemaVersion: 1, taskId, ...opened, port: runtime.port };
  } },
  status: { async execute(project, input): Promise<StatusResult> {
    parseInput(CommandInput, input); const runtime = await getRuntime(project); const port = runtime?.port ?? null;
    return { schemaVersion: 1, running: runtime !== null, port, tasks: await pruneOpenSessions(project, port) };
  } },
  stop: { async execute(project, input) {
    parseInput(CommandInput, input);
    await stopServer(project);
    const sessions = await takeOpenSessions(project);
    await closeOrcaTabs(project.root, sessions);
    return { stopped: true };
  } },
};
