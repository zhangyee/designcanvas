import { afterEach, expect, it } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as core from '../../core/src/index.js';
import { createLocalCommentHost } from '../src/comments/local-host.js';
import type { StudioClient } from '../src/api/client.js';
import { board } from './editing-fixture.js';
const roots: string[] = []; afterEach(async () => { for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true }); });
async function fixture() {
  const root = await mkdtemp(join(tmpdir(), 'dc-comments-ui-')); roots.push(root); const project = await core.initializeProject(root); const task = await core.createTask(project, { name: 'Comments' }); const document = board();
  await core.applyTransaction(project, { schemaVersion: 1, taskId: task.taskId, baseTaskRevision: 0, operations: [{ type: 'variant.create', variantId: crypto.randomUUID(), artboards: [document] }] });
  const client = { async command(name: string, input: Record<string, unknown>) {
    const id = String(input.taskId);
    if (name === 'comments list') { const view = await core.readComments(project, id); const manifest = await core.readTask(project, id); return { ...view, staleIds: view.comments.filter(comment => comment.anchor.baseTaskRevision !== manifest.taskRevision).map(comment => comment.id) }; }
    if (name === 'comments create') return core.createComment(project, id, input as never);
    if (name === 'comments update') { const { schemaVersion: _, taskId: __, ...rest } = input; return core.updateComment(project, id, rest as never); }
    throw new Error(name);
  } } as StudioClient;
  // Strip envelopes exactly as the server handler does before calling the core API.
  const original = client.command; client.command = ((name: string, input: Record<string, unknown>) => { if (name === 'comments create') { const { schemaVersion: _, taskId, ...rest } = input; return core.createComment(project, String(taskId), rest as never); } return original(name, input); }) as StudioClient['command'];
  const host = createLocalCommentHost(client); await host.list(task.taskId);
  return { host, project, taskId: task.taskId, document };
}
it('keeps captured draft revisions and refetches conflict without overwrite', async () => {
  const { host, project, taskId, document } = await fixture();
  const made = await host.create(taskId, { baseRevision: 0, anchor: { artboardId: document.id, baseTaskRevision: 1, baseArtboardRevision: 1 }, body: 'First' });
  await core.updateComment(project, taskId, { baseRevision: 1, commentId: made.comment.id, body: 'External' }); await host.list(taskId);
  await expect(host.update(taskId, { baseRevision: 1, commentId: made.comment.id, body: 'Old draft' })).rejects.toMatchObject({ code: 'COMMENTS_CONFLICT' });
  expect(host.snapshot().comments[0]!.body).toBe('External'); expect((await core.readComments(project, taskId)).revision).toBe(2);
  await expect(host.list(crypto.randomUUID())).rejects.toThrow('COMMENT_TASK_MISMATCH');
});
it('notifies subscribers when only canonical staleness changes', async () => {
  const { host, project, taskId, document } = await fixture();
  await host.create(taskId, { baseRevision: 0, anchor: { artboardId: document.id, baseTaskRevision: 1, baseArtboardRevision: 1 }, body: 'Check' }); let notifications = 0; host.onChange(() => notifications++);
  await core.applyTransaction(project, { schemaVersion: 1, taskId, baseTaskRevision: 1, operations: [{ type: 'task.rename', name: 'Renamed' }] }); await host.list(taskId);
  expect(host.snapshot().revision).toBe(1); expect(host.snapshot().staleIds).toHaveLength(1); expect(notifications).toBe(1);
});
