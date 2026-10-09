import { expect, it } from 'vitest';
import type { TransactionV1 } from '@designcanvas/core';
import { TransactionQueue } from '../src/sync/transaction-queue.js';
const op = { type: 'task.rename', name: 'Edited' } as const;
it('captures the gesture base, queues remote events, and commits exactly once', async () => {
  const writes: TransactionV1[] = []; const events: number[] = [];
  const queue = new TransactionQueue('task', 4, async tx => { writes.push(tx); return { revision: 6, changedArtboards: ['a'] }; }, event => { events.push(event.revision); });
  queue.begin(); queue.receive({ revision: 5, changedArtboards: ['b'] });
  expect(events).toEqual([]); expect(writes).toEqual([]);
  await queue.end([op]);
  expect(writes).toHaveLength(1); expect(writes[0]!.baseTaskRevision).toBe(4);
  expect(events).toEqual([5, 6]); expect(queue.status).toBe('saved');
  await expect(queue.end([op])).rejects.toThrow('NO_GESTURE');
});
it('discards failed temporary work and exposes conflict and offline states', async () => {
  for (const [code, status] of [['REVISION_CONFLICT', 'conflict'], ['NETWORK_ERROR', 'offline']] as const) {
    const applied: number[] = [];
    const queue = new TransactionQueue('task', 1, async () => { throw Object.assign(new Error(code), { code }); }, event => { applied.push(event.revision); });
    queue.begin(); queue.receive({ revision: 2, changedArtboards: ['a'] });
    await expect(queue.end([op])).rejects.toThrow(code);
    expect(queue.status).toBe(status); expect(applied).toEqual([2]); expect(queue.pending).toBe(false);
  }
});
it('keeps saved status when validation rejects an edit without implying a network outage', async () => {
  const queue = new TransactionQueue('task', 1, async () => { throw Object.assign(new Error('quota'), { code: 'LAYER_LIMIT' }); }, () => {});
  queue.begin(); await expect(queue.end([op])).rejects.toThrow('quota'); expect(queue.status).toBe('saved');
});
