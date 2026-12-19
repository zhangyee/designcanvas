import { expect, it } from 'vitest';
import { setup } from '../../core/test/transaction-fixture.js';
import { snapshotCommands } from '../src/commands/snapshot.js';

it('accepts designScope in snapshot create and returns the saved design version', async () => {
  const { project, taskId } = await setup();
  const create = snapshotCommands['snapshot create']!;
  const input = { schemaVersion: 1, taskId, baseTaskRevision: 1, name: 'Initial dashboard' };

  await expect(create.execute(project, { ...input, designScope: 'screen' })).rejects.toMatchObject({ code: 'INVALID_INPUT' });
  await expect(create.execute(project, { ...input, designScope: 'canvas' })).resolves.toMatchObject({
    name: 'v1.0.0 · Canvas · Initial dashboard',
  });
  const list = snapshotCommands['snapshot list']!;
  await expect(list.execute(project, { schemaVersion: 1, taskId })).resolves.toContainEqual(expect.objectContaining({
    name: 'v1.0.0 · Canvas · Initial dashboard',
  }));
});
