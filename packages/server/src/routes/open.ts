import { readTaskView, DesignCanvasError } from '@designcanvas/core';
import type { ProjectContext } from '@designcanvas/core';
import type { Auth } from '../auth.js';
export async function issueOpen(project: ProjectContext, auth: Auth, body: unknown, origin: string): Promise<{ url: string }> {
  if (!body || typeof body !== 'object' || !('taskId' in body) || typeof body.taskId !== 'string' || Object.keys(body).some(key => key !== 'taskId')) throw new DesignCanvasError('INVALID_INPUT', 'Open requires a taskId');
  await readTaskView(project, body.taskId, 'none');
  return { url: `${origin}/open?t=${auth.issue(body.taskId)}` };
}
