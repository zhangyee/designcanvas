import { once } from 'node:events';
import { child } from './transaction-process.js';
import { randomUUID } from 'node:crypto';
import { readFile, readdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import * as core from '../src/index.js';
import { setup } from './transaction-fixture.js';

it.each(['bootId', 'startedAt'] as const)('reclaims a stale claim whose PID is live but %s differs', async field => {
  const { project, taskId } = await setup();
  const directory = await core.taskLockDirectory(project, taskId);
  let owner: Record<string, unknown> = {};
  await core.withTaskLock(project, taskId, async () => {
    const name = (await readdir(directory)).find(name => name.endsWith('.json'))!;
    owner = JSON.parse(await readFile(join(directory, name), 'utf8'));
  });
  // The current process is alive but does not own this earlier incarnation's claim.
  expect(() => process.kill(process.pid, 0)).not.toThrow();
  const stale = `${process.pid}-${randomUUID()}.json`;
  await writeFile(join(directory, stale), JSON.stringify({ ...owner, ticket: 1, [field]: field === 'bootId' ? randomUUID() : '1:0' }), { mode: 0o600 });
  await expect(core.withTaskLock(project, taskId, async () => 'acquired', 50)).resolves.toBe('acquired');
  expect(await readdir(directory)).not.toContain(stale);
});

it('fails closed on corrupt identity fields without deleting the claim', async () => {
  const { project, taskId } = await setup();
  const directory = await core.taskLockDirectory(project, taskId);
  const corrupt = `${process.pid}-${randomUUID()}.json`;
  await writeFile(join(directory, corrupt), JSON.stringify({ pid: process.pid, ticket: 1, bootId: 7, startedAt: null }), { mode: 0o600 });
  await expect(core.withTaskLock(project, taskId, async () => 'must not run', 50)).rejects.toMatchObject({ code: 'LOCK_CORRUPT' });
  expect(await readdir(directory)).toContain(corrupt);
});

it.runIf(process.platform === 'darwin')('reads a real macOS process incarnation with microsecond start time and boot UUID', async () => {
  const identities = await core.readProcessIdentities([process.pid]);
  const identity = identities.get(process.pid)!;
  expect(core.UuidSchema.safeParse(identity.bootId).success).toBe(true);
  const [seconds, microseconds] = identity.startedAt.split(':').map(Number);
  expect(seconds).toBeGreaterThan(0);
  expect(seconds).toBeLessThanOrEqual(Math.floor(Date.now() / 1000));
  expect(microseconds).toBeGreaterThanOrEqual(0);
  expect(microseconds).toBeLessThan(1_000_000);
  expect((await core.readProcessIdentities([process.pid])).get(process.pid)).toEqual(identity);
});

it('uses the injected identity probe to reclaim PID reuse and fails closed when probing fails', async () => {
  const { project, taskId } = await setup();
  const directory = await core.taskLockDirectory(project, taskId);
  const bootId = randomUUID();
  const stale = `${process.pid}-${randomUUID()}.json`;
  await writeFile(join(directory, stale), JSON.stringify({ schemaVersion: 1, pid: process.pid, ticket: 1, bootId, startedAt: '100:1' }), { mode: 0o600 });
  const probe: core.ProcessIdentityProbe = async pids => new Map(pids.map(pid => [pid, { bootId, startedAt: '100:2' }]));
  await expect(core.withTaskLock(project, taskId, async () => 'acquired', 50, probe)).resolves.toBe('acquired');
  expect(await readdir(directory)).not.toContain(stale);
  await expect(core.withTaskLock(project, taskId, async () => 'must not run', 50, async () => { throw new Error('probe unavailable'); })).rejects.toMatchObject({ code: 'LOCK_IDENTITY_UNAVAILABLE' });
});

it('preserves a genuine live claim and does not probe repeatedly while waiting', async () => {
  const { project, taskId } = await setup();
  const directory = await core.taskLockDirectory(project, taskId);
  const bootId = randomUUID();
  const live = `${process.pid}-${randomUUID()}.json`;
  await writeFile(join(directory, live), JSON.stringify({ schemaVersion: 1, pid: process.pid, ticket: 1, bootId, startedAt: '100:1' }), { mode: 0o600 });
  let probes = 0;
  const probe: core.ProcessIdentityProbe = async pids => { probes++; return new Map(pids.map(pid => [pid, { bootId, startedAt: '100:1' }])); };
  await expect(core.withTaskLock(project, taskId, async () => 'must not run', 30, probe)).rejects.toMatchObject({ code: 'LOCK_BUSY' });
  expect(await readdir(directory)).toContain(live);
  expect(probes).toBe(1);
});

it('rechecks a new incarnation before removing a claim when a cached PID is reused during the wait', async () => {
  const { project, taskId } = await setup();
  const directory = await core.taskLockDirectory(project, taskId);
  const bootId = randomUUID();
  const oldClaim = `${process.ppid}-${randomUUID()}.json`;
  const newClaim = `${process.ppid}-${randomUUID()}.json`;
  const claim = { schemaVersion: 1, pid: process.ppid, ticket: 1, bootId, startedAt: '100:1' };
  await writeFile(join(directory, oldClaim), JSON.stringify(claim), { mode: 0o600 });
  let peerProbes = 0;
  const probe: core.ProcessIdentityProbe = async pids => {
    if (pids.includes(process.ppid)) {
      peerProbes++;
      if (peerProbes === 1) await writeFile(join(directory, newClaim), JSON.stringify({ ...claim, ticket: 0, startedAt: '100:2' }), { mode: 0o600 });
    }
    return new Map(pids.map(pid => [pid, { bootId, startedAt: pid === process.ppid && peerProbes > 1 ? '100:2' : '100:1' }]));
  };
  await expect(core.withTaskLock(project, taskId, async () => 'must not run', 30, probe)).rejects.toMatchObject({ code: 'LOCK_BUSY' });
  expect(await readdir(directory)).toContain(newClaim);
  expect(await readdir(directory)).not.toContain(oldClaim);
});

it('rejects malformed probe output before publishing an owner claim', async () => {
  const { project, taskId } = await setup();
  const probe: core.ProcessIdentityProbe = async pids => new Map(pids.map(pid => [pid, { bootId: randomUUID(), startedAt: '100:1', unexpected: true }]));
  await expect(core.withTaskLock(project, taskId, async () => 'must not run', 30, probe)).rejects.toMatchObject({ code: 'LOCK_IDENTITY_UNAVAILABLE' });
  expect(await readdir(await core.taskLockDirectory(project, taskId))).toEqual([]);
});

it.each(['restricted owner', 'restricted observer', 'both restricted'] as const)('keeps live claims and recovers PID reuse with %s', async mode => {
  const { project, taskId } = await setup();
  const directory = await core.taskLockDirectory(project, taskId);
  const name = `${process.ppid}-${randomUUID()}.json`;
  const bootId = randomUUID();
  const claim = { schemaVersion: mode === 'restricted observer' ? 1 : 2, bootId: mode === 'restricted observer' ? bootId : null, pid: process.ppid, startedAt: '100:1', ticket: 1 };
  await writeFile(join(directory, name), JSON.stringify(claim), { mode: 0o600 });
  let startedAt = claim.startedAt;
  const probe: core.ProcessIdentityProbe = async pids => new Map(pids.map(pid => [pid, { bootId: mode === 'restricted owner' ? bootId : null, startedAt }]));
  await expect(core.withTaskLock(project, taskId, async () => 'must not run', 10, probe)).rejects.toMatchObject({ code: 'LOCK_BUSY' });
  expect(await readdir(directory)).toEqual([name]);
  startedAt = '100:2';
  await core.withTaskLock(project, taskId, async () => {
    const names = await readdir(directory);
    expect(names).toHaveLength(1);
    expect(JSON.parse(await readFile(join(directory, names[0]!), 'utf8'))).toMatchObject({
      schemaVersion: mode === 'restricted owner' ? 1 : 2, pid: process.pid, startedAt,
    });
  }, 30, probe);
  expect(await readdir(directory)).toEqual([]);
});

it('does not delete a restricted live claim when the peer probe returns no identity', async () => {
  const { project, taskId } = await setup();
  const directory = await core.taskLockDirectory(project, taskId);
  const name = `${process.ppid}-${randomUUID()}.json`;
  await writeFile(join(directory, name), JSON.stringify({ schemaVersion: 2, bootId: null, pid: process.ppid, startedAt: '100:1', ticket: 1 }));
  const probe: core.ProcessIdentityProbe = async pids => new Map(pids.map(pid => [pid, pid === process.pid ? { bootId: randomUUID(), startedAt: '101:1' } : null]));
  await expect(core.withTaskLock(project, taskId, async () => 'must not run', 10, probe)).rejects.toMatchObject({ code: 'LOCK_IDENTITY_UNAVAILABLE' });
  expect(await readdir(directory)).toEqual([name]);
});

it.runIf(process.platform === 'darwin')('waits for a suspended sandbox owner and recovers its lock and staged asset only after death', async () => {
  const { project, taskId } = await setup();
  const directory = await core.taskLockDirectory(project, taskId);
  const owner = child(project, `
    const sink = (await core.assetSinkFactory(project))();
    await core.withTaskLock(project, '${taskId}', async () => {
      process.send('held');
      await new Promise(resolve => process.once('message', resolve));
    });
  `, true);
  const staging = async () => (await readdir(project.dataRoot)).filter(name => name.startsWith('.asset-import-'));
  try {
    await Promise.race([once(owner.process, 'message'), owner.exited.then(result => { throw new Error(result.stderr); })]);
    owner.process.kill('SIGSTOP');
    const names = await readdir(directory);
    expect(names).toHaveLength(1);
    expect(JSON.parse(await readFile(join(directory, names[0]!), 'utf8'))).toMatchObject({ schemaVersion: 2, bootId: null, pid: owner.process.pid });
    await expect(core.withTaskLock(project, taskId, async () => 'must not run', 30)).rejects.toMatchObject({ code: 'LOCK_BUSY' });
    expect(await readdir(directory)).toEqual(names);
    await core.cleanupAssetInputs(project);
    expect(await staging()).toHaveLength(1);
  } finally {
    owner.process.kill('SIGKILL');
    await owner.exited;
  }
  await expect(core.withTaskLock(project, taskId, async () => 'acquired', 100)).resolves.toBe('acquired');
  expect(await readdir(directory)).toEqual([]);
  await core.cleanupAssetInputs(project);
  expect(await staging()).toEqual([]);
});
