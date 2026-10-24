import { expect, it } from 'vitest';
import { initializeProject, createTask } from '@designcanvas/core';
import { startServer, stopServer } from '../../server/src/index.js';
import { fixture } from './cli-fixture.js';

it('shares view state across actual CLI processes only while the owning server lives', async () => {
  const s = await fixture(); const project = await initializeProject(s.project, { runtimeRoot: s.runtime });
  const { taskId } = await createTask(project, { name: 'Live task' });
  const input = { schemaVersion: 1, taskId }; const state = { selectedNodeIds: [], visibleArtboardIds: [], dirty: true };
  for (const command of [['view'], ['view', 'get'], ['view', 'set']]) expect((await s.cli(command, { ...input, ...(command[1] === 'set' ? state : {}) })).envelope.error.code).toBe('VIEW_UNAVAILABLE');
  await startServer(project);
  try {
    expect((await s.cli(['view', '--task', taskId])).envelope.error.code).toBe('VIEW_UNAVAILABLE');
    expect((await s.cli(['view', 'set'], { ...input, ...state })).envelope.data).toEqual({ ok: true });
    expect((await s.cli(['view', '--task', taskId])).envelope.data).toMatchObject({ taskId, taskName: 'Live task', taskRevision: 0, ...state, openCommentCount: 0 });
    await stopServer(project); await startServer(project);
    expect((await s.cli(['view', 'get'], input)).envelope.error.code).toBe('VIEW_UNAVAILABLE');
  } finally { await stopServer(project); }
});
