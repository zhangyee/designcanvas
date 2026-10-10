import { readdir } from 'node:fs/promises';
import { expect, it } from 'vitest';
import { applyTransaction, disposePreparedAssets, initializeProject, MAX_BASE64_CHUNK_BYTES, openTask, parseJsonStream, preparedAssetInfo, getObjectSize, inspectObject, streamObject, createTask, putObject } from '../src/index.js';
import type { TransactionV1 } from '../src/index.js';
import { fixture } from './storage-fixture.js';
import { png } from '../../../test/fixtures/assets.js';

it('accepts the exact chunk boundary and discards encoded text into private prepared input', async () => {
  const project = await initializeProject(await fixture());
  async function* source() { yield Buffer.from('{"operations":[{"data":["'); for (let n = 0; n < MAX_BASE64_CHUNK_BYTES; n += 65536) yield Buffer.alloc(Math.min(65536, MAX_BASE64_CHUNK_BYTES - n), 65); yield Buffer.from('"]}]}'); }
  const input = await parseJsonStream(source(), project) as any;
  try { expect(preparedAssetInfo(input.operations[0].data, project).byteLength).toBe(MAX_BASE64_CHUNK_BYTES / 4 * 3); }
  finally { await disposePreparedAssets(input); }
});
it('cleans an interrupted parser after a completed binary chunk without committing anything', async () => {
  const project = await initializeProject(await fixture());
  async function* source() { yield Buffer.from('{"operations":[{"data":[' + JSON.stringify(png.toString('base64')) + ','); throw new Error('Transport interrupted'); }
  await expect(parseJsonStream(source(), project)).rejects.toMatchObject({ code: 'INVALID_JSON' });
  expect((await readdir(project.dataRoot)).filter(name => name.startsWith('.asset-import-'))).toEqual([]);
});
it('disposes prepared handles when strict transaction validation rejects the surrounding input', async () => {
  const project = await initializeProject(await fixture()); const task = await createTask(project, { name: 'Strict input' });
  const raw = { schemaVersion: 1, taskId: task.taskId, baseTaskRevision: 0, unexpected: true, operations: [{ type: 'asset.import', encoding: 'base64', mediaType: 'image/png', data: png.toString('base64') }] };
  const input = await parseJsonStream((async function* () { yield Buffer.from(JSON.stringify(raw)); })(), project);
  await expect(applyTransaction(project, input as TransactionV1)).rejects.toBeDefined();
  expect((await readdir(project.dataRoot)).filter(name => name.startsWith('.asset-import-'))).toEqual([]);
});
it('inspects and streams a task-local binary without returning an aggregated object', async () => {
  const project = await initializeProject(await fixture()); const task = openTask(project, (await createTask(project, { name: 'Stream' })).taskId); const sha = await putObject(task, png);
  expect(await inspectObject(task, sha)).toMatchObject({ byteLength: png.length, head: png.subarray(0, 48) });
  let length = 0; for await (const chunk of streamObject(task, sha)) length += chunk.length;
  expect(length).toBe(await getObjectSize(task, sha));
});
it('does not accumulate one JSON-array slot for every decoded asset chunk', async () => {
  const project = await initializeProject(await fixture()); const parts = Array(10000).fill('AAAA');
  const retained: number[] = [];
  const input = await parseJsonStream((async function* () { yield Buffer.from(JSON.stringify({ operations: [{ data: parts }] })); })(), project, { onAssetChunk: slots => retained.push(slots) }) as any;
  try { expect(preparedAssetInfo(input.operations[0].data, project).byteLength).toBe(30000); expect(retained).toHaveLength(10000); expect(Math.max(...retained)).toBe(0); }
  finally { await disposePreparedAssets(input); }
});
