import { expect, it, vi } from 'vitest';
import { executeOffline } from '../src/offline-client.js';
import { executeOnline } from '../src/server-client.js';
import { toEnvelope } from '../src/envelope.js';
import { service } from '../../server/test/fixture.js';
import { brief, fixture } from './cli-fixture.js';
import { cp, rm } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import { readTask } from '@designcanvas/core';
function normalize(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(normalize);
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(Object.entries(value).filter(([key]) => !['updatedAt', 'createdAt'].includes(key) && !(key === 'id' && 'manifestObject' in value)).map(([key, item]) => [key, normalize(item)]));
}
it('preserves exact results and errors for every command family across transports', async () => {
  const s = await service();
  for (const [command, input] of [
    ['variant rename', { schemaVersion: 1, taskId: s.taskId, variantId: s.variantId, baseTaskRevision: 0, name: 'Stale' }],
    ['variant rename', { schemaVersion: 1, taskId: s.taskId, variantId: s.variantId, baseTaskRevision: 1, name: ' \t' }],
    ['variant rename', { schemaVersion: 1, taskId: s.taskId, variantId: randomUUID(), baseTaskRevision: 1, name: 'Missing' }],
    ['task show', { schemaVersion: 1, taskId: s.taskId }], ['brief show', { schemaVersion: 1, taskId: s.taskId }], ['variant list', { schemaVersion: 1, taskId: s.taskId }], ['artboard list', { schemaVersion: 1, taskId: s.taskId }], ['context', { schemaVersion: 1, taskId: s.taskId, artboardId: s.artboard.id }], ['snapshot list', { schemaVersion: 1, taskId: s.taskId }],
    ['task rename', { schemaVersion: 1, taskId: s.taskId, baseTaskRevision: 0, name: 'Stale' }], ['brief set', { schemaVersion: 1, taskId: s.taskId, baseTaskRevision: 0, brief }], ['variant create', { schemaVersion: 1, taskId: s.taskId, baseTaskRevision: 0 }], ['artboard replace', { schemaVersion: 1 }], ['context', { schemaVersion: 1, taskId: s.taskId, artboardId: s.artboard.id, taskRevision: 0 }], ['transaction apply', s.patch(0, 'color', 'red')], ['snapshot create', { schemaVersion: 1, taskId: s.taskId, baseTaskRevision: 0, name: 'Stale' }], ['unknown', {}],
  ] as const) {
    const capture = async (fn: () => Promise<unknown>) => { try { return { ok: true, data: await fn() }; } catch (error) { return toEnvelope(error); } };
    expect(await capture(() => executeOnline(s.project, command, input))).toEqual(await capture(() => executeOffline(command, input, s.project.root)));
  }
  expect(await executeOnline(s.project, 'transaction apply', s.patch(1, 'color', 'blue'))).toMatchObject({ revision: 2 });
  expect(await executeOffline('context', { schemaVersion: 1, taskId: s.taskId, artboardId: s.artboard.id, nodeId: s.artboard.nodes[0]!.id }, s.project.root)).toMatchObject({ node: { component: { style: { color: 'blue' } } } });
});
it('produces matching successful writes and manifests from identical canonical state for every family', async () => {
  const s = await service(); const task = { schemaVersion: 1, taskId: s.taskId }; const backup = join(s.root, 'parity-backup');
  let revision = 1;
  const commands: [string, Record<string, unknown>][] = [
    ['variant rename', { ...task, variantId: s.variantId, name: '极简 · Minimal' }],
    ['task rename', { ...task, name: 'Renamed' }],
    ['brief set', { ...task, brief: { ...brief, confirmed: true } }],
    ['variant create', { ...task, variantId: randomUUID(), name: 'Alternative' }],
    ['artboard replace', { ...task, artboard: { ...s.artboard, name: 'Changed' } }],
    ['transaction apply', { ...task, operations: s.patch(1, 'color', 'orange').operations }],
    ['snapshot create', { ...task, name: 'Saved' }],
  ];
  for (const [command, input] of commands) {
    await cp(s.project.dataRoot, backup, { recursive: true });
    const request = { ...input, baseTaskRevision: revision++ };
    const offline = await executeOffline(command, request, s.project.root, { runtimeRoot: s.project.runtimeRoot });
    const offlineManifest = await readTask(s.project, s.taskId);
    await rm(s.project.dataRoot, { recursive: true }); await cp(backup, s.project.dataRoot, { recursive: true }); await rm(backup, { recursive: true });
    const online = await executeOnline(s.project, command, request);
    expect(normalize(online)).toEqual(normalize(offline));
    const onlineManifest = await readTask(s.project, s.taskId);
    expect(normalize(onlineManifest)).toEqual(normalize(offlineManifest));
    expect(onlineManifest.taskRevision).toBe(revision);
  }
  const input = { ...task, artboardId: s.artboard.id };
  expect(await executeOnline(s.project, 'context', input)).toEqual(await executeOffline('context', input, s.project.root));
});
it('open --json spawns a reusable daemon in Orca and stop ends it', async () => {
  const { cli, root } = await fixture();
  vi.stubEnv('ORCA_CLI_COMMAND', resolve('packages/cli/test/fixtures/fake-orca.mjs'));
  vi.stubEnv('FAKE_ORCA_LOG', join(root, 'orca.jsonl')); vi.stubEnv('FAKE_ORCA_MODE', 'create'); vi.stubEnv('FAKE_ORCA_REDEEM', '1');
  await cli(['init']);
  const taskId = (await cli(['task', 'create'], { schemaVersion: 1, name: 'Open' })).envelope.data.taskId;
  try {
    const opened = await cli(['open'], { schemaVersion: 1, taskId }); expect(opened.exitCode).toBe(0); expect(opened.stderr).toBe('');
    expect(opened.envelope.data).toMatchObject({ schemaVersion: 1, taskId, browserPageId: 'page-1', port: expect.any(Number), reused: false });
    expect(opened.stdout).not.toContain('/open?t=');
    expect((await cli(['status'])).envelope.data.running).toBe(true);
    expect((await cli(['task', 'show'], { schemaVersion: 1, taskId })).envelope.data.name).toBe('Open');
  } finally { try { expect((await cli(['stop'])).exitCode).toBe(0); } finally { vi.unstubAllEnvs(); } }
  expect((await cli(['status'])).envelope.data.running).toBe(false);
});
