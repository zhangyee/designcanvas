import { randomUUID } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { openTask } from '@designcanvas/core';
import { expect, it } from 'vitest';
import { service } from './fixture.js';

it('keeps historical batches readable by CLI only and rejects the retired browser delivery commands', async () => {
  const s = await service();
  const { project, taskId, origin } = s;
  const batchId = randomUUID();
  const commentId = randomUUID();
  const threadId = randomUUID();
  const directory = join(openTask(project, taskId).root, 'feedback');
  await mkdir(directory, { mode: 0o700 });
  await writeFile(join(directory, batchId + '.json'), JSON.stringify({
    request: { schemaVersion: 1, taskId, requestId: batchId, items: [{ commentId }], mode: 'send', expectedCommentRevision: 1 },
    createdAt: new Date().toISOString(), threadId,
    items: [{ commentId, body: 'Archived feedback', anchor: { artboardId: randomUUID(), baseTaskRevision: 1, baseArtboardRevision: 1 } }],
    delivery: { status: 'queued', queueId: 'old-id' },
  }), { mode: 0o600 });
  const input = { schemaVersion: 1, taskId, batchId };
  const read = await (await s.cli('/internal/command', { command: 'feedback show', input })).json();
  expect(read).toMatchObject({ ok: true, data: { items: [{ body: 'Archived feedback' }] } });
  expect(JSON.stringify(read)).not.toContain(threadId);
  const { cookie, csrf } = await s.browser();
  for (const command of ['feedback show', 'feedback submit', 'feedback state', 'feedback status']) {
    const response = await fetch(origin + '/commands', {
      method: 'POST', headers: { cookie, origin, 'content-type': 'application/json', 'x-csrf-token': csrf },
      body: JSON.stringify({ command, input: command === 'feedback state' ? { schemaVersion: 1, taskId } : input }),
    });
    expect(response.ok).toBe(false);
    expect(await response.text()).not.toContain('Archived feedback');
  }
});
