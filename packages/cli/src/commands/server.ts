import { sweepExportStaging } from '../export/staging-area.js';
import { DesignCanvasError, UuidSchema, readComments, readTaskView, type ProjectContext, type TaskReadView } from '@designcanvas/core';
import { getRuntime, stopServer } from '../../../server/src/index.js';
import { ensureServer, internalRequest } from '../server-client.js';
import { closeOrcaTabs, openInOrca, OrcaHostError, selectLocalWorktree } from '../hosts/orca.js';
import { pruneOpenSessions, takeOpenSessions, writeOpenSession } from '../hosts/open-sessions.js';
import type { OpenSession } from '../hosts/open-sessions.js';
import { openInSystemBrowser } from '../hosts/system.js';
import { interactiveTerminal } from '../task-picker.js';
import { connectEmbeddedBrowser } from '../hosts/embedded.js';
import { parseInput } from '../io.js';
import { CommandInput, OpenInput } from './schema.js';
import type { Command } from './index.js';
type ConnectedBrowser = 'codex' | 'claude' | 'system';
type OpenTaskDetails = { taskName: string; designVersion?: NonNullable<TaskReadView['designVersion']> };
export type OpenResult = OpenTaskDetails & (
  | { schemaVersion: 1; taskId: string; browserPageId: string; port: number; reused: boolean }
  | { schemaVersion: 1; taskId: string; port: number; browser: ConnectedBrowser; projectHash: string; opened: boolean; browserPageId?: string }
);
export interface StatusResult { schemaVersion: 1; running: boolean; port: number | null; tasks: (OpenSession & { commentsOpen: number })[] }
function openTaskDetails(task: TaskReadView): OpenTaskDetails {
  return { taskName: task.name, ...(task.designVersion ? { designVersion: task.designVersion } : {}) };
}
async function openedTaskDetails(project: ProjectContext, task: TaskReadView): Promise<OpenTaskDetails> {
  try {
    return openTaskDetails(await readTaskView(project, task.taskId, 'current'));
  } catch (error) {
    if (error instanceof DesignCanvasError && error.code === 'TASK_NOT_FOUND') return { taskName: task.name };
    throw error;
  }
}
export function hasOrcaContext(env: NodeJS.ProcessEnv = process.env): boolean {
  return Boolean(env.ORCA_TERMINAL_HANDLE || env.ORCA_WORKTREE_ID || env.ORCA_CLI_COMMAND);
}
async function localBrowser(projectRoot: string, browser?: 'orca' | 'system'): Promise<'orca' | 'system'> {
  const env = process.env;
  if (browser === 'orca' || (!browser && hasOrcaContext(env))) return 'orca';
  const unattended = ['CI', 'CONTINUOUS_INTEGRATION', 'GITHUB_ACTIONS', 'BUILD_NUMBER', 'TF_BUILD', 'BUILDKITE', 'JENKINS_URL', 'CODEX_CI', 'SSH_CLIENT', 'SSH_CONNECTION', 'SSH_TTY'].some(key => Boolean(env[key]));
  if (!unattended) {
    const skill = env.DESIGNCANVAS_SKILL_ENTRY === '1';
    if (!browser && !skill) {
      try {
        await selectLocalWorktree(projectRoot);
        return 'orca';
      } catch (error) {
        if (!(error instanceof OrcaHostError)) throw error;
      }
    }
    if (process.platform === 'darwin' && (browser === 'system' || skill || interactiveTerminal(process.stdin, process.stdout, env))) return 'system';
  }
  throw new DesignCanvasError('BROWSER_HOST_UNAVAILABLE', 'Open Studio from a local macOS session with a browser or select a registered local Orca workspace.');
}
export const serverCommands: Record<string, Command> = {
  open: { async execute(project, input): Promise<OpenResult> {
    const { taskId, browser, connectionId, browserPageId } = parseInput(OpenInput, input);
    const task = await readTaskView(project, taskId, 'current');
    // The loaded Skill opens saved design content after conversation review.
    // Future-schema read views may have content this client cannot interpret.
    if (process.env.DESIGNCANVAS_SKILL_ENTRY === '1') {
      if (!task.readOnly && !task.variants.some(variant => variant.artboards.length > 0) && !task.canvasItems?.length) {
        throw new DesignCanvasError('DESIGN_NOT_READY', 'Review the brief as Markdown in this conversation, obtain explicit confirmation of that exact revision, then generate and verify saved artboards before opening Studio. If already confirmed, complete generation in this conversation.');
      }
    }
    if (browser === 'codex' || browser === 'claude') {
      if (!connectionId) {
        const runtime = await ensureServer(project);
        return { schemaVersion: 1, taskId, port: runtime.port, browser, projectHash: project.projectHash, opened: false, ...openTaskDetails(task) };
      }
      const runtime = await getRuntime(project);
      if (!runtime) throw new DesignCanvasError('SERVER_OFFLINE', 'The Studio service stopped before the browser connected. Open the task again.', { retryable: true });
      await connectEmbeddedBrowser(project, runtime, { taskId, connectionId });
      const page = browserPageId === undefined ? {} : { browserPageId };
      await writeOpenSession(project, { taskId, ...page, browser, port: runtime.port, openedAt: new Date().toISOString() });
      return { schemaVersion: 1, taskId, ...page, port: runtime.port, browser, projectHash: project.projectHash, opened: true, ...await openedTaskDetails(project, task) };
    }
    const host = await localBrowser(project.root, browser);
    await sweepExportStaging();
    const runtime = await ensureServer(project);
    const response = await internalRequest(project, '/internal/open', host === 'system' ? { taskId, browser: host } : { taskId }, runtime);
    if (!response.ok) throw new DesignCanvasError('OPEN_FAILED', 'Could not issue a Studio browser token');
    const result = await response.json() as { url?: unknown; connectionId?: unknown };
    if (typeof result?.url !== 'string') throw new DesignCanvasError('OPEN_FAILED', 'Local service returned an invalid Studio token response');
    if (host === 'system') {
      const id = UuidSchema.safeParse(result.connectionId);
      if (!id.success) throw new DesignCanvasError('OPEN_FAILED', 'Missing Studio launch confirmation ID');
      await openInSystemBrowser(result.url, runtime.port);
      await connectEmbeddedBrowser(project, runtime, { taskId, connectionId: id.data });
      await writeOpenSession(project, { taskId, browser: host, port: runtime.port, openedAt: new Date().toISOString() });
      return { schemaVersion: 1, taskId, port: runtime.port, browser: host, projectHash: project.projectHash, opened: true, ...await openedTaskDetails(project, task) };
    }
    const opened = await openInOrca({ url: result.url, worktree: project.root, port: runtime.port });
    await writeOpenSession(project, { taskId, browserPageId: opened.browserPageId, port: runtime.port, openedAt: new Date().toISOString() });
    return { schemaVersion: 1, taskId, ...opened, port: runtime.port, ...await openedTaskDetails(project, task) };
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
    await closeOrcaTabs(project.root, sessions.filter(session => !('browser' in session)));
    return { stopped: true };
  } },
};
