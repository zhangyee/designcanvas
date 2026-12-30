import { readTaskView, DesignCanvasError, UuidSchema, type ProjectContext } from '@designcanvas/core';
import { z } from 'zod';
import type { Auth } from '../auth.js';
import type { BrowserConnections } from './connect.js';

const OpenRequest = z.object({ taskId: UuidSchema, browser: z.literal('system').optional() }).strict();

export async function issueOpen(project: ProjectContext, auth: Auth, connections: BrowserConnections, body: unknown, origin: string) {
  const parsed = OpenRequest.safeParse(body);
  if (!parsed.success) throw new DesignCanvasError('INVALID_INPUT', 'Invalid Studio open request');
  const { taskId, browser } = parsed.data;
  await readTaskView(project, taskId, 'none');
  const connectionId = browser === 'system' ? connections.trackLaunch(taskId) : undefined;
  return { url: `${origin}/open?t=${auth.issue(taskId, connectionId)}`, ...(connectionId ? { connectionId } : {}) };
}
