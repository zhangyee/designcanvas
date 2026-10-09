import { expect, it, vi } from 'vitest';
import * as core from '@designcanvas/core';
import { variantCommands } from '../src/commands/variant.js';
import { artboard, fixture } from './cli-fixture.js';
import { successEnvelope } from '../src/envelope.js';

it('returns the committed creation result even when a real snapshot restore removes it before the handler returns', async () => {
  const { project: root, runtime } = await fixture();
  const project = await core.initializeProject(root, { runtimeRoot: runtime });
  const task = await core.createTask(project, { name: 'Race' });
  const snapshot = await core.createSnapshot(project, task.taskId, 'Before creation', 0);
  const canonical = core.importArtboardHtml(artboard());
  const apply = core.applyTransaction;
  // Only the scheduling boundary is wrapped; both commits and all storage are real.
  const scheduler = vi.spyOn(core, 'applyTransaction').mockImplementation(async (...args) => {
    const commit = await apply(...args);
    await core.restoreSnapshot(project, task.taskId, snapshot.id, commit.revision);
    return commit;
  });
  try {
    const result = await variantCommands['variant create']!.execute(project, { schemaVersion: 1, taskId: task.taskId, baseTaskRevision: 1, name: 'Committed direction', artboards: [canonical] });
    expect((await core.readTask(project, task.taskId)).variants).toEqual([]);
    expect(JSON.parse(JSON.stringify(successEnvelope(result)))).toMatchObject({ schemaVersion: 1, ok: true, data: { number: 1, name: 'Committed direction', artboards: [{ id: canonical.id, name: 'Checkout', object: expect.stringMatching(/^[a-f0-9]{64}$/) }] } });
  } finally { scheduler.mockRestore(); }
});
