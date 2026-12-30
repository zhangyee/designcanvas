import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { chmod, readFile, readdir, stat, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import * as core from '../src/index.js';
import { readDocument, setup } from './transaction-fixture.js';
import { child } from './transaction-process.js';

async function held(writer: ReturnType<typeof child>) {
  await Promise.race([once(writer.process, 'message'), writer.exited.then(result => { throw new Error(`Writer exited before acquiring lock: ${result.stderr}`); })]);
}
async function fixture() {
  const state = await setup();
  const board = await readDocument(state.project, state.taskId);
  return { ...state, anchor: { artboardId: board.id, nodeId: board.nodes[0]!.id, baseTaskRevision: 1, baseArtboardRevision: board.artboardRevision } };
}
it('reads missing comments without writing and creates a private sidecar without changing canonical data', async () => {
  const { project, taskId, anchor } = await fixture();
  const before = await core.readTask(project, taskId);
  expect(await core.readComments(project, taskId)).toEqual({ revision: 0, comments: [] });
  await expect(stat(core.commentsPath(project, taskId))).rejects.toMatchObject({ code: 'ENOENT' });
  const result = await core.createComment(project, taskId, { baseRevision: 0, anchor, body: '<b>Plain text</b>' });
  expect(result).toMatchObject({ revision: 1, comment: { anchor, body: '<b>Plain text</b>', status: 'open' } });
  expect(core.CommentV1Schema.safeParse(result.comment).success).toBe(true);
  expect((await stat(core.commentsPath(project, taskId))).mode & 0o777).toBe(0o600);
  expect(await core.readTask(project, taskId)).toEqual(before);
  expect((await readdir(core.openTask(project, taskId).root)).filter(name => name.endsWith('.tmp'))).toEqual([]);
  await chmod(core.commentsPath(project, taskId), 0o644);
  expect((await core.readComments(project, taskId)).comments).toEqual([result.comment]);
  expect((await stat(core.commentsPath(project, taskId))).mode & 0o777).toBe(0o600);
});
it('requires CAS for every mutation, including no-ops, without leaking bodies', async () => {
  const { project, taskId, anchor } = await fixture();
  const { comment } = await core.createComment(project, taskId, { baseRevision: 0, anchor, body: 'private-body' });
  const actions = [
    (baseRevision: number) => core.createComment(project, taskId, { baseRevision, anchor, body: 'private-body' }),
    (baseRevision: number) => core.updateComment(project, taskId, { baseRevision, commentId: comment.id, body: comment.body }),
    (baseRevision: number) => core.resolveComments(project, taskId, { baseRevision, commentIds: [] }),
    (baseRevision: number) => core.clearResolvedComments(project, taskId, { baseRevision }),
    (baseRevision: number) => core.removeComment(project, taskId, { baseRevision, commentId: comment.id }),
  ];
  for (const action of actions) {
    await expect(action(0)).rejects.toMatchObject({ code: 'COMMENTS_CONFLICT', details: { currentRevision: 1 } });
    await expect(action(undefined as unknown as number)).rejects.toMatchObject({ code: 'INVALID_COMMENT_INPUT' });
    try { await action(0); } catch (error) { expect(String(error)).not.toContain('private-body'); }
  }
  expect((await core.readComments(project, taskId)).comments).toEqual([comment]);
});
it('serializes independent writer processes and keeps only the winning sidecar', async () => {
  const { project, taskId, anchor } = await fixture();
  const children = ['A', 'B'].map(body => child(project, `try { const r = await core.createComment(project, ${JSON.stringify(taskId)}, ${JSON.stringify({ baseRevision: 0, anchor, body })}); console.log(JSON.stringify({revision:r.revision})); } catch(e) { console.log(JSON.stringify({code:e.code})); } process.disconnect();`));
  const results = await Promise.all(children.map(writer => writer.exited));
  expect(results.map(result => result.code)).toEqual([0, 0]);
  expect(results.map(result => JSON.parse(result.stdout))).toEqual(expect.arrayContaining([{ revision: 1 }, { code: 'COMMENTS_CONFLICT' }]));
  expect((await core.readComments(project, taskId)).comments).toHaveLength(1);
});
it('updates and resolves without changing anchors, keeps no-op timestamps, and reopens cleanly', async () => {
  const { project, taskId, anchor } = await fixture();
  const { comment } = await core.createComment(project, taskId, { baseRevision: 0, anchor, body: 'A' });
  expect(await core.updateComment(project, taskId, { baseRevision: 1, commentId: comment.id, body: 'A' })).toEqual({ revision: 1, comment });
  const edited = await core.updateComment(project, taskId, { baseRevision: 1, commentId: comment.id, body: 'B', status: 'resolved' });
  expect(edited).toMatchObject({ revision: 2, comment: { anchor, body: 'B', status: 'resolved', resolvedBy: 'user' } });
  expect(edited.comment.resolvedAt).toBe(edited.comment.updatedAt);
  expect(await core.resolveComments(project, taskId, { baseRevision: 2, all: true })).toEqual({ revision: 2, comments: [edited.comment], openCount: 0, openIds: [] });
  const reopened = await core.updateComment(project, taskId, { baseRevision: 2, commentId: comment.id, status: 'open' });
  expect(reopened).toMatchObject({ revision: 3, comment: { status: 'open', anchor } });
  expect(reopened.comment).not.toHaveProperty('resolvedAt');
  expect(reopened.comment).not.toHaveProperty('resolvedBy');
});
it('resolves a selected set atomically, clears only resolved comments, and removes only a named comment', async () => {
  const { project, taskId, anchor } = await fixture();
  const a = await core.createComment(project, taskId, { baseRevision: 0, anchor, body: 'A' });
  const b = await core.createComment(project, taskId, { baseRevision: 1, anchor, body: 'B' });
  await expect(core.resolveComments(project, taskId, { baseRevision: 2, commentIds: [a.comment.id, randomUUID()] })).rejects.toMatchObject({ code: 'COMMENT_NOT_FOUND' });
  expect((await core.readComments(project, taskId)).revision).toBe(2);
  const resolved = await core.resolveComments(project, taskId, { baseRevision: 2, commentIds: [a.comment.id, a.comment.id] });
  expect(resolved).toMatchObject({ revision: 3, comments: [{ id: a.comment.id, status: 'resolved', resolvedBy: 'agent' }] });
  expect(await core.clearResolvedComments(project, taskId, { baseRevision: 3 })).toEqual({ revision: 4, comments: [b.comment] });
  expect(await core.clearResolvedComments(project, taskId, { baseRevision: 4 })).toEqual({ revision: 4, comments: [b.comment] });
  await expect(core.removeComment(project, taskId, { baseRevision: 4, commentId: '*' })).rejects.toMatchObject({ code: 'INVALID_COMMENT_INPUT' });
  expect(await core.removeComment(project, taskId, { baseRevision: 4, commentId: b.comment.id })).toEqual({ revision: 5 });
  await expect(core.removeComment(project, taskId, { baseRevision: 5, commentId: b.comment.id })).rejects.toMatchObject({ code: 'COMMENT_NOT_FOUND' });
  expect(await core.resolveComments(project, taskId, { baseRevision: 5, all: true })).toEqual({ revision: 5, comments: [], openCount: 0, openIds: [] });
});
it('validates new anchors and logical region bounds before persisting', async () => {
  const { project, taskId, anchor } = await fixture();
  await expect(core.createComment(project, taskId, { baseRevision: 0, anchor: { ...anchor, artboardId: randomUUID() }, body: 'A' })).rejects.toMatchObject({ code: 'ARTBOARD_NOT_FOUND' });
  await expect(core.createComment(project, taskId, { baseRevision: 0, anchor: { ...anchor, nodeId: randomUUID() }, body: 'A' })).rejects.toMatchObject({ code: 'NODE_NOT_FOUND' });
  for (const region of [{ x: -1, y: 0, width: 1, height: 1 }, { x: 0, y: 0, width: Infinity, height: 1 }, { x: 799, y: 0, width: 2, height: 1 }, { x: 0, y: 599, width: 1, height: 2 }]) {
    await expect(core.createComment(project, taskId, { baseRevision: 0, anchor: { ...anchor, region }, body: 'A' })).rejects.toMatchObject({ code: 'INVALID_COMMENT_INPUT' });
  }
  expect((await core.readComments(project, taskId)).revision).toBe(0);
  await expect(core.createComment(project, taskId, { baseRevision: 0, anchor: { ...anchor, region: { x: 0, y: 0, width: 800, height: 600 } }, body: 'A' })).resolves.toMatchObject({ revision: 1 });
});
it('rejects malformed bodies and immutable-field updates with private errors', async () => {
  const { project, taskId, anchor } = await fixture();
  for (const body of ['', 'private-body'.repeat(4096), { secret: 'private-body' }]) {
    const error = await core.createComment(project, taskId, { baseRevision: 0, anchor, body: body as string }).catch(error => error);
    expect(error).toMatchObject({ code: 'INVALID_COMMENT_INPUT' });
    expect(String(error)).not.toContain('private-body');
  }
  const { comment } = await core.createComment(project, taskId, { baseRevision: 0, anchor, body: 'x'.repeat(4096) });
  await expect(core.updateComment(project, taskId, { baseRevision: 1, commentId: comment.id, body: 'new', anchor } as Parameters<typeof core.updateComment>[2])).rejects.toMatchObject({ code: 'INVALID_COMMENT_INPUT' });
  expect((await core.readComments(project, taskId)).comments[0]?.body).toHaveLength(4096);
});
it('marks stale targets without mutating and keeps them editable, resolvable and removable', async () => {
  const { project, taskId, anchor, artboard } = await fixture();
  const { comment } = await core.createComment(project, taskId, { baseRevision: 0, anchor, body: 'A' });
  const sidecar = await core.readComments(project, taskId);
  expect((await core.readCommentList(project, taskId)).anchorStates[comment.id]).toBe('current');
  await core.applyTransaction(project, { schemaVersion: 1, taskId, baseTaskRevision: 1, operations: [{ type: 'task.rename', name: 'Renamed' }] });
  expect((await core.readCommentList(project, taskId)).anchorStates[comment.id]).toBe('current');
  expect(await core.readComments(project, taskId)).toEqual(sidecar);
  await core.applyTransaction(project, { schemaVersion: 1, taskId, baseTaskRevision: 2, operations: [{ type: 'artboard.delete', artboardId: artboard.id }] });
  expect((await core.readCommentList(project, taskId)).anchorStates[comment.id]).toBe('missing');
  await core.updateComment(project, taskId, { baseRevision: 1, commentId: comment.id, body: 'still editable' });
  await core.resolveComments(project, taskId, { baseRevision: 2, all: true });
  await core.removeComment(project, taskId, { baseRevision: 3, commentId: comment.id });
  expect(await core.readComments(project, taskId)).toEqual({ revision: 4, comments: [] });
});
it('rejects missing tasks, traversal and symlink sidecars before writes', async () => {
  const { project, taskId, anchor, root } = await fixture();
  for (const [id, code] of [[randomUUID(), 'TASK_NOT_FOUND'], ['../escape', 'INVALID_TASK_ID']]) {
    await expect(core.createComment(project, id!, { baseRevision: 0, anchor, body: 'A' })).rejects.toMatchObject({ code });
  }
  const target = join(root, 'outside'); await writeFile(target, 'untouched');
  await symlink(target, core.commentsPath(project, taskId));
  await expect(core.readComments(project, taskId)).rejects.toMatchObject({ code: 'UNSAFE_PATH' });
  await expect(core.createComment(project, taskId, { baseRevision: 0, anchor, body: 'A' })).rejects.toMatchObject({ code: 'UNSAFE_PATH' });
  expect(await readFile(target, 'utf8')).toBe('untouched');
});
it('fails closed on malformed sidecars, mismatched task identity and duplicate IDs without body leakage', async () => {
  const { project, taskId, anchor } = await fixture();
  const { comment } = await core.createComment(project, taskId, { baseRevision: 0, anchor, body: 'private-body' });
  for (const bytes of ['{"body":"private-body",', JSON.stringify({ schemaVersion: 1, taskId: randomUUID(), revision: 1, comments: [comment] }), JSON.stringify({ schemaVersion: 1, taskId, revision: 1, comments: [comment, comment] })]) {
    await writeFile(core.commentsPath(project, taskId), bytes);
    const error = await core.readComments(project, taskId).catch(error => error);
    expect(error).toMatchObject({ code: 'COMMENTS_CORRUPT' }); expect(String(error)).not.toContain('private-body');
    await expect(core.createComment(project, taskId, { baseRevision: 1, anchor, body: 'B' })).rejects.toMatchObject({ code: 'COMMENTS_CORRUPT' });
    expect(await readFile(core.commentsPath(project, taskId), 'utf8')).toBe(bytes);
  }
});
it('moves comments through task trash and restore unchanged', async () => {
  const { project, taskId, anchor } = await fixture();
  await core.createComment(project, taskId, { baseRevision: 0, anchor, body: 'A' });
  const bytes = await readFile(core.commentsPath(project, taskId));
  await core.trashTask(project, taskId);
  await expect(core.readComments(project, taskId)).rejects.toMatchObject({ code: 'TASK_NOT_FOUND' });
  await core.restoreTask(project, taskId);
  expect(await readFile(core.commentsPath(project, taskId))).toEqual(bytes);
});
it('recovers a killed comment lock owner and does not acquire the design lock', async () => {
  const { project, taskId, anchor } = await fixture();
  const owner = child(project, `await core.withCommentsLock(project, ${JSON.stringify(taskId)}, async () => { process.send('held'); await new Promise(() => {}); });`);
  await held(owner);
  owner.process.kill('SIGKILL'); await owner.exited;
  await expect(core.createComment(project, taskId, { baseRevision: 0, anchor, body: 'recovered' })).resolves.toMatchObject({ revision: 1 });
  const design = child(project, `await core.withTaskLock(project, ${JSON.stringify(taskId)}, async () => { process.send('held'); await new Promise(resolve => process.once('message', resolve)); }); process.disconnect();`);
  await held(design);
  try { await expect(core.createComment(project, taskId, { baseRevision: 1, anchor, body: 'independent' })).resolves.toMatchObject({ revision: 2 }); }
  finally { design.process.send('release'); await design.exited; }
});
it('preserves a live comment owner on timeout and releases its claim after errors', async () => {
  const { project, taskId, anchor } = await fixture();
  const owner = child(project, `await core.withCommentsLock(project, ${JSON.stringify(taskId)}, async () => { process.send('held'); await new Promise(resolve => process.once('message', resolve)); }); process.disconnect();`);
  await held(owner);
  try { await expect(core.createComment(project, taskId, { baseRevision: 0, anchor, body: 'blocked' })).rejects.toMatchObject({ code: 'COMMENTS_LOCK_BUSY', retryable: true }); }
  finally { owner.process.send('release'); await owner.exited; }
  await expect(core.withCommentsLock(project, taskId, async () => { throw new Error('test failure'); })).rejects.toThrow('test failure');
  await expect(core.createComment(project, taskId, { baseRevision: 0, anchor, body: 'after release' })).resolves.toMatchObject({ revision: 1 });
});

it('checks node patches without a snapshot and treats unverifiable regions conservatively', async () => {
  const { project, taskId, anchor, patch } = await fixture();
  const element = await core.createComment(project, taskId, { baseRevision: 0, anchor, body: 'Accent' });
  const { nodeId, ...area } = anchor;
  const region = await core.createComment(project, taskId, { baseRevision: 1, anchor: { ...area, region: { x: 1, y: 1, width: 20, height: 10 } }, body: 'Layout' });
  await core.applyTransaction(project, patch(1, 'color', 'red'));
  expect(await core.readCommentList(project, taskId)).toMatchObject({
    revision: 2, openCount: 2, anchorStates: { [element.comment.id]: 'changed', [region.comment.id]: 'unverified' },
  });
});
