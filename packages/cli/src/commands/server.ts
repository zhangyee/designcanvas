import { sweepExportStaging } from '../export/staging-area.js';
import { DesignCanvasError, readComments, readTaskView } from '@designcanvas/core';
import { getRuntime, stopServer } from '../../../server/src/index.js';
import { ensureServer, internalRequest } from '../server-client.js';
import { closeOrcaTabs, openInOrca } from '../hosts/orca.js';
import { pruneOpenSessions, takeOpenSessions, writeOpenSession } from '../hosts/open-sessions.js';
import type { OpenSession } from '../hosts/open-sessions.js';
import { parseInput } from '../io.js';
import { CommandInput, TaskInput } from './schema.js';
import type { Command } from './index.js';
export interface OpenResult { schemaVersion: 1; taskId: string; browserPageId: string; port: number; reused: boolean }
export interface StatusResult { schemaVersion: 1; running: boolean; port: number | null; tasks: (OpenSession & { commentsOpen: number })[] }
export const serverCommands: Record<string, Command> = {
  open: { async execute(project, input): Promise<OpenResult> {
    const { taskId } = parseInput(TaskInput, input);
    // The loaded Skill opens saved design content after conversation review.
    // Future-schema read views may have content this client cannot interpret.
    if (process.env.DESIGNCANVAS_SKILL_ENTRY === '1') {
      const task = await readTaskView(project, taskId);
      if (!task.readOnly && !task.variants.some(variant => variant.artboards.length > 0) && !task.canvasItems?.length) {
        throw new DesignCanvasError('DESIGN_NOT_READY', 'Review the brief as Markdown in this conversation, obtain explicit confirmation of that exact revision, then generate and verify saved artboards before opening Studio. If already confirmed, complete generation in this conversation.');
      }
    }
    await sweepExportStaging();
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
    const sessions = await pruneOpenSessions(project, port);
    const tasks = await Promise.all(sessions.map(async session => {
      try { return { ...session, commentsOpen: (await readComments(project, session.taskId)).comments.filter(comment => comment.status === 'open').length }; }
      catch (error) {
        // A normal task deletion can outlive its browser session. Keep the
        // record for restore/stop, but do not invent a count for a missing task.
        if (error instanceof DesignCanvasError && error.code === 'TASK_NOT_FOUND') return null;
        throw error;
      }
    }));
    return { schemaVersion: 1, running: runtime !== null, port, tasks: tasks.filter(task => task !== null) };
  } },
  stop: { async execute(project, input) {
    parseInput(CommandInput, input);
    await stopServer(project);
    const sessions = await takeOpenSessions(project);
    await closeOrcaTabs(project.root, sessions);
    return { stopped: true };
  } },
};
