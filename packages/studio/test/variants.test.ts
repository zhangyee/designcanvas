// @vitest-environment node
import { expect, it } from 'vitest';
import * as core from '../../core/src/index.js';
import { setup } from '../../core/test/transaction-fixture.js';
import { variantCommands } from '../../cli/src/commands/variant.js';

it('never reuses a deleted variant number, including after restoring a snapshot', async () => {
  const { project, taskId } = await setup();
  const create = (baseTaskRevision: number) => variantCommands['variant create']!.execute(project, { schemaVersion: 1, taskId, baseTaskRevision });
  const second = await create(1) as { id: string; number: number };
  expect(second.number).toBe(2);
  expect(variantCommands['variant delete']).toBeDefined();
  await variantCommands['variant delete']!.execute(project, { schemaVersion: 1, taskId, baseTaskRevision: 2, variantId: second.id });
  expect(await create(3)).toMatchObject({ number: 3, name: 'Variant #3' });
  const manifest = await core.readTask(project, taskId);
  await core.applyTransaction(project, { schemaVersion: 1, taskId, baseTaskRevision: 4, operations: [{ type: 'snapshot.restore', snapshotId: manifest.snapshots[0]!.id }] });
  expect(await create(5)).toMatchObject({ number: 4, name: 'Variant #4' });
});
