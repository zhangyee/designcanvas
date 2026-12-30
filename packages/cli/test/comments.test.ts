import { randomUUID } from 'node:crypto';
import { readFile, readdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { applyTransaction, commentsPath, createComment, createTask, importArtboardHtml, initializeProject, readComments } from '@designcanvas/core';
import { artboard, fixture } from './cli-fixture.js';
import { startServer, stopServer } from '../../server/src/index.js';
import { readOpenSessions, writeOpenSession } from '../src/hosts/open-sessions.js';
import { assetOperation } from '../../../test/fixtures/assets.js';

async function setup(options: { fakeOrca?: boolean } = {}) {
  const f = await fixture(false, options);
  const project = await initializeProject(f.project, { runtimeRoot: f.runtime });
  const { taskId } = await createTask(project, { name: 'Comments' });
  const board = importArtboardHtml(artboard());
  await applyTransaction(project, { schemaVersion: 1, taskId, baseTaskRevision: 0, operations: [{ type: 'variant.create', variantId: randomUUID(), artboards: [board] }] });
  return { ...f, coreProject: project, taskId, board, anchor: { artboardId: board.id, nodeId: board.nodes[0]!.id, baseTaskRevision: 1, baseArtboardRevision: 1 } };
}
const secret = 'Make the title lighter. PRIVATE COMMENT';
it('requires an explicit task, accepts --task or JSON identity and rejects disagreement', async () => {
  const s = await setup();
  expect((await s.cli(['comments', 'list'])).envelope.error.code).toBe('INVALID_INPUT');
  for (const [args, input] of [
    [['comments', 'list', '--task', s.taskId], undefined],
    [['comments', 'list'], { schemaVersion: 1, taskId: s.taskId }],
    [['comments', 'list', '--task', s.taskId], { schemaVersion: 1, taskId: s.taskId }],
  ] as const) expect((await s.cli([...args], input)).envelope.data).toEqual({ revision: 0, comments: [], staleIds: [], taskRevision: 1, anchorStates: {}, openCount: 0, openIds: [] });
  expect((await s.cli(['comments', 'list', '--task', randomUUID()], { schemaVersion: 1, taskId: s.taskId })).envelope.error.code).toBe('INVALID_INPUT');
  expect((await s.cli(['comments', 'list', '--task', 'invalid'])).envelope.error.code).toBe('INVALID_ARGUMENTS');
});
it('exposes bodies only in list --json and preserves CAS, no-op and resolution semantics', async () => {
  const s = await setup(); const base = { schemaVersion: 1, taskId: s.taskId };
  const invoke = async (command: string, input: object, json = true) => {
    const result = await s.cli(['comments', command], { ...base, ...input }, false, json);
    expect(result.stderr).not.toContain(secret);
    if (command !== 'list' || !json) expect(result.stdout).not.toContain(secret);
    return result;
  };
  const made = await invoke('create', { baseRevision: 0, anchor: s.anchor, body: secret });
  expect(made.exitCode).toBe(0); expect(made.envelope.data.revision).toBe(1);
  expect(made.envelope.data.comment).not.toHaveProperty('body'); const commentId = made.envelope.data.comment.id;
  expect((await invoke('list', {})).stdout).toContain(secret);
  expect((await invoke('list', {}, false)).envelope.data.comments[0]).not.toHaveProperty('body');
  const bytes = await readFile(commentsPath(s.coreProject, s.taskId));
  expect((await invoke('update', { baseRevision: 1, commentId, body: secret })).envelope.data.revision).toBe(1);
  expect(await readFile(commentsPath(s.coreProject, s.taskId))).toEqual(bytes);
  for (const [command, input] of [
    ['create', { anchor: s.anchor, body: secret }], ['update', { commentId, body: secret }],
    ['resolve', { all: true }], ['clear', {}], ['remove', { commentId }],
  ] as const) {
    expect((await invoke(command, input)).envelope.error.code).toBe('INVALID_INPUT');
    expect((await invoke(command, { ...input, baseRevision: 0 })).envelope.error.code).toBe('COMMENTS_CONFLICT');
  }
  expect((await invoke('resolve', { baseRevision: 1, commentIds: [commentId, randomUUID()] })).envelope.error.code).toBe('COMMENT_NOT_FOUND');
  expect((await invoke('resolve', { baseRevision: 1, commentIds: [commentId, commentId] })).envelope.data.comments).toHaveLength(1);
  expect((await invoke('resolve', { baseRevision: 2, all: true })).envelope.data.revision).toBe(2);
  expect((await invoke('update', { baseRevision: 2, commentId, status: 'open' })).envelope.data.revision).toBe(3);
  expect((await invoke('clear', { baseRevision: 3 })).envelope.data.comments).toHaveLength(1);
  expect((await invoke('remove', { baseRevision: 3, commentId })).envelope.data.revision).toBe(4);
  expect((await invoke('list', {})).envelope.data.comments).toEqual([]);
});
it('lists stale IDs without writes and allows lifecycle operations on deleted anchors', async () => {
  const s = await setup();
  const { comment } = await createComment(s.coreProject, s.taskId, { baseRevision: 0, anchor: s.anchor, body: secret });
  const base = { schemaVersion: 1, taskId: s.taskId };
  expect((await s.cli(['comments', 'list'], base)).envelope.data.staleIds).toEqual([]);
  await applyTransaction(s.coreProject, { ...base, schemaVersion: 1, baseTaskRevision: 1, operations: [{ type: 'artboard.delete', artboardId: s.board.id }] });
  const bytes = await readFile(commentsPath(s.coreProject, s.taskId));
  expect((await s.cli(['comments', 'list'], base)).envelope.data.staleIds).toEqual([comment.id]);
  expect(await readFile(commentsPath(s.coreProject, s.taskId))).toEqual(bytes);
  expect((await s.cli(['comments', 'update'], { ...base, baseRevision: 1, commentId: comment.id, body: 'edited' })).exitCode).toBe(0);
  expect((await s.cli(['comments', 'resolve'], { ...base, baseRevision: 2, all: true })).exitCode).toBe(0);
  expect((await s.cli(['comments', 'clear'], { ...base, baseRevision: 3 })).envelope.data).toEqual({ revision: 4, comments: [] });
});
it('serializes competing CLI writers and keeps malformed sidecars and input errors private', async () => {
  const s = await setup(); const base = { schemaVersion: 1, taskId: s.taskId };
  const results = await Promise.all([1, 2].map(() => s.cli(['comments', 'create'], { ...base, baseRevision: 0, anchor: s.anchor, body: secret })));
  expect(results.map(result => result.envelope.ok).sort()).toEqual([false, true]);
  expect(results.find(result => !result.envelope.ok)?.envelope.error.code).toBe('COMMENTS_CONFLICT');
  expect((await readComments(s.coreProject, s.taskId)).revision).toBe(1);
  const invalid = await s.cli(['comments', 'create'], { ...base, baseRevision: 1, anchor: s.anchor, body: secret, [secret]: secret });
  expect(invalid.envelope.error.code).toBe('INVALID_INPUT'); expect(invalid.stdout + invalid.stderr).not.toContain(secret);
  await writeFile(commentsPath(s.coreProject, s.taskId), `{"body":"${secret}",`);
  for (const command of ['list', 'create', 'update', 'remove', 'resolve', 'clear']) {
    const input = command === 'create' ? { anchor: s.anchor, body: secret } : ['update', 'remove'].includes(command) ? { commentId: randomUUID() } : command === 'resolve' ? { all: true } : {};
    const result = await s.cli(['comments', command], { ...base, ...(command === 'list' ? {} : { baseRevision: 1 }), ...input });
    expect(result.envelope.error.code).toBe('COMMENTS_CORRUPT'); expect(result.stdout + result.stderr).not.toContain(secret);
  }
});
it('redacts real online CLI mutation responses and reports body-free status and diagnostic errors', async () => {
  const s = await setup({ fakeOrca: true }); const base = { schemaVersion: 1, taskId: s.taskId };
  const runtime = await startServer(s.coreProject);
  try {
    await writeOpenSession(s.coreProject, { taskId: s.taskId, browserPageId: 'test', port: runtime.port, openedAt: new Date().toISOString() });
    const create = await s.cli(['comments', 'create', '--task', s.taskId], { ...base, baseRevision: 0, anchor: s.anchor, body: secret });
    expect(create.envelope.data.comment).not.toHaveProperty('body'); const commentId = create.envelope.data.comment.id;
    const list = await s.cli(['comments', 'list', '--task', s.taskId]); expect(list.stdout).toContain(secret); expect(list.stderr).toBe('');
    const outputs = [create, await s.cli(['comments', 'list', '--task', s.taskId], undefined, false, false)];
    for (const [command, extra] of [['update', { commentId, body: secret }], ['resolve', { all: true }]] as const) outputs.push(await s.cli(['comments', command], { ...base, baseRevision: 1, ...extra }));
    outputs.push(await s.cli(['comments', 'clear'], { ...base, baseRevision: 2 }));
    outputs.push(await s.cli(['comments', 'remove'], { ...base, baseRevision: 3, commentId }));
    const status = await s.cli(['status']); expect(status.envelope.data.tasks[0].commentsOpen).toBe(0); outputs.push(status, await s.cli(['doctor']));
    for (const result of outputs) expect(result.stdout + result.stderr).not.toContain(secret);
    await writeFile(commentsPath(s.coreProject, s.taskId), `{"body":"${secret}",`);
    for (const args of [['status'], ['doctor'], ['comments', 'list', '--task', s.taskId], ['view', '--task', s.taskId]]) {
      const result = await s.cli(args); expect(result.stdout + result.stderr).not.toContain(secret);
    }
  } finally { await stopServer(s.coreProject); }
});
it.each([false, true])('preserves prepared asset handles and cleans staging on --task mismatch online=%s', async online => {
  const s = await setup(); const base = { schemaVersion: 1, baseTaskRevision: 1, operations: [assetOperation()] };
  if (online) await startServer(s.coreProject);
  try {
    const mismatch = await s.cli(['transaction', 'apply', '--task', randomUUID()], { ...base, taskId: s.taskId });
    expect(mismatch.envelope.error.code).toBe('INVALID_INPUT');
    expect((await readdir(s.coreProject.dataRoot)).filter(name => name.startsWith('.asset-import-'))).toEqual([]);
    const invalid = await s.cli(['transaction', 'apply', '--task', s.taskId], { ...base, unexpected: true });
    expect(invalid.envelope.error.code).toBe('INVALID_INPUT');
    expect((await readdir(s.coreProject.dataRoot)).filter(name => name.startsWith('.asset-import-'))).toEqual([]);
    const malformed = join(s.root, 'malformed.json'); await writeFile(malformed, JSON.stringify(base).slice(0, -1) + ',');
    expect((await s.cli(['transaction', 'apply', '--task', s.taskId, '--input', malformed])).envelope.error.code).toBe('INVALID_JSON');
    expect((await readdir(s.coreProject.dataRoot)).filter(name => name.startsWith('.asset-import-'))).toEqual([]);
    const result = await s.cli(['transaction', 'apply', '--task', s.taskId], base);
    expect(result.envelope).toMatchObject({ ok: true, data: { revision: 2, importedAssets: [{ mediaType: 'image/png' }] } });
    expect((await readdir(s.coreProject.dataRoot)).filter(name => name.startsWith('.asset-import-'))).toEqual([]);
  } finally { if (online) await stopServer(s.coreProject); }
});
it('keeps healthy sessions in status after task deletion without removing tracked sessions', async () => {
  const s = await setup(); const { taskId: healthyId } = await createTask(s.coreProject, { name: 'Healthy' });
  const runtime = await startServer(s.coreProject);
  try {
    for (const taskId of [s.taskId, healthyId]) await writeOpenSession(s.coreProject, { taskId, browserPageId: taskId, port: runtime.port, openedAt: new Date().toISOString() });
    expect((await s.cli(['task', 'delete', '--task', s.taskId])).exitCode).toBe(0);
    const status = await s.cli(['status']);
    expect(status.envelope).toMatchObject({ ok: true, data: { running: true, port: runtime.port, tasks: [{ taskId: healthyId, commentsOpen: 0 }] } });
    expect(status.envelope.data.tasks).toHaveLength(1);
    expect(await readOpenSessions(s.coreProject)).toHaveLength(2);
    expect((await s.cli(['task', 'restore', '--task', s.taskId])).exitCode).toBe(0);
    expect((await s.cli(['status'])).envelope.data.tasks).toHaveLength(2);
    await writeFile(commentsPath(s.coreProject, healthyId), `{"body":"${secret}",`);
    const corrupt = await s.cli(['status']); expect(corrupt.envelope.error.code).toBe('COMMENTS_CORRUPT');
    expect(corrupt.stdout + corrupt.stderr).not.toContain(secret);
  } finally { await stopServer(s.coreProject); }
});

it('keeps task-wide counts across a selected pair, an unrelated design edit and a new request', async () => {
  const s = await setup();
  const { taskId, coreProject, board } = s;
  const base = { schemaVersion: 1 as const, taskId };
  const ids: string[] = [];
  for (const [i, node] of board.nodes.entries()) {
    const { comment } = await createComment(coreProject, taskId, { baseRevision: i, anchor: { ...s.anchor, nodeId: node.id }, body: 'Review ' + i });
    ids.push(comment.id);
  }
  expect(ids).toHaveLength(4);
  const list = async () => (await s.cli(['comments', 'list'], base)).envelope.data;
  expect(await list()).toMatchObject({ openCount: 4, openIds: ids, staleIds: [] });
  const resolve = async (baseRevision: number, commentIds: string[]) => (await s.cli(['comments', 'resolve'], { ...base, baseRevision, commentIds })).envelope.data;
  expect(await resolve(4, ids.slice(0, 2))).toMatchObject({ revision: 5, openCount: 2, openIds: ids.slice(2) });
  expect(await resolve(5, ids.slice(0, 2))).toMatchObject({ revision: 5, openCount: 2, openIds: ids.slice(2) });
  const replacement = structuredClone(board);
  replacement.nodes[1]!.hidden = true;
  await applyTransaction(coreProject, { ...base, baseTaskRevision: 1, operations: [{ type: 'artboard.replace', artboard: replacement }] });
  await applyTransaction(coreProject, { ...base, baseTaskRevision: 2, operations: [{ type: 'task.rename', name: 'Another version' }] });
  const live = await list();
  expect(live.comments).toHaveLength(4);
  expect(live.openIds).toEqual(ids.slice(2));
  expect(ids.map(id => live.anchorStates[id])).toEqual(['changed', 'changed', 'current', 'current']);
  expect(await resolve(live.revision, live.openIds)).toMatchObject({ revision: 6, openCount: 0, openIds: [] });
  expect(await list()).toMatchObject({ revision: 6, openCount: 0, openIds: [] });
});
