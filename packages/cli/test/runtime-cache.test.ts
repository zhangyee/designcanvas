import { mkdtemp, mkdir, readFile, writeFile, cp, rm, chmod, stat, realpath, rename, readdir, symlink } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { afterEach, expect, it, vi } from 'vitest';
import { service } from '../../server/test/fixture.js';
import { interceptPublisherBridge } from './fixtures/publisher-bridge.js';
import { assembleSkill, sealRuntime, verifySkill } from '../src/distribution/skill-bundle.js';
const roots: string[] = [];
afterEach(async () => { vi.restoreAllMocks(); for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true }); });
const api = async () => {
  const module = await import('../src/bootstrap.js').catch(() => ({}));
  expect(module, 'verified bootstrap API must be available').toHaveProperty('prepareRuntime');
  return module as typeof import('../src/bootstrap.js');
};
async function fixture() {
  const root = await mkdtemp(join(tmpdir(), 'dc-runtime-cache-')); roots.push(root);
  const runtimeRoot = join(root, 'package'); await mkdir(runtimeRoot);
  const identity = JSON.parse(await readFile('packages/cli/dist/runtime-identity.json', 'utf8'));
  for (const file of identity.files) { await mkdir(join(runtimeRoot, file.path, '..'), { recursive: true }); await cp(join('packages/cli', file.path), join(runtimeRoot, file.path)); }
  const sealed = await sealRuntime({ runtimeRoot, identity: { sourceRevision: identity.sourceRevision, buildKind: 'development' } });
  const skillRoot = join(root, 'relocated 中文 skill');
  const manifest = await assembleSkill({ runtimeRoot, templateRoot: join(runtimeRoot, 'dist/managed'), destination: skillRoot, identity: { sourceRevision: sealed.sourceRevision, buildKind: sealed.buildKind } });
  const projectRoot = join(root, 'target'); await mkdir(projectRoot);
  return { root, runtimeRoot, skillRoot, projectRoot, cacheRoot: join(root, 'cache'), runtimeStateRoot: join(root, 'state'), mode: 'installed' as const, manifest };
}
it('publishes one verified complete cache under concurrent preparation and separates project data', async () => {
  const { prepareRuntime } = await api(); const f = await fixture();
  const results = await Promise.all(Array.from({ length: 4 }, () => prepareRuntime(f)));
  expect(new Set(results.map(r => r.bin)).size).toBe(1);
  expect(results[0]!.bin).toBe(join(f.cacheRoot, f.manifest.bundleDigest, 'runtime/cli/dist/bin.js'));
  const capture = join(results[0]!.bin, '..', 'designcanvas-webkit-capture');
  expect((await stat(capture)).mode & 0o777).toBe(0o700);
  expect(await readFile(capture)).toEqual(await readFile('packages/cli/dist/designcanvas-webkit-capture'));
  expect(await verifySkill(join(f.cacheRoot, f.manifest.bundleDigest))).toEqual(f.manifest);
  const secondProject = join(f.root, 'other-target'); await mkdir(secondProject);
  const other = await prepareRuntime({ ...f, projectRoot: secondProject });
  expect(other.bin).toBe(results[0]!.bin); expect(other.project.dataRoot).not.toBe(results[0]!.project.dataRoot);
  expect(await stat(join(f.skillRoot, '.designcanvas')).catch(() => null)).toBeNull();
});
it('uses a read-only relocated installed tree and never needs the source package', async () => {
  const { prepareRuntime } = await api(); const f = await fixture(); await rm(f.runtimeRoot, { recursive: true }); await chmod(f.skillRoot, 0o555);
  try { expect((await prepareRuntime(f)).manifest).toEqual(f.manifest); } finally { await chmod(f.skillRoot, 0o755); }
});
it.each(['unknown', 'corrupt'])('preserves and refuses %s existing cache entries', async kind => {
  const { prepareRuntime } = await api(); const f = await fixture(); const destination = join(f.cacheRoot, f.manifest.bundleDigest);
  if (kind === 'unknown') { await mkdir(destination, { recursive: true }); await writeFile(join(destination, 'user.txt'), 'keep'); }
  else { await prepareRuntime(f); await writeFile(join(destination, 'runtime/cli/dist/bin.js'), 'corrupt'); }
  await expect(prepareRuntime(f)).rejects.toMatchObject({ code: expect.stringMatching(/^DISTRIBUTION_/) });
  expect(await readFile(join(destination, kind === 'unknown' ? 'user.txt' : 'runtime/cli/dist/bin.js'), 'utf8')).toBe(kind === 'unknown' ? 'keep' : 'corrupt');
});
it.each(['missing', 'corrupt'])('rejects %s installed execution bytes before touching target data even with a warm cache', async kind => {
  const { prepareRuntime } = await api(); const f = await fixture(); await prepareRuntime(f); await rm(join(f.projectRoot, '.designcanvas'), { recursive: true });
  const path = join(f.skillRoot, 'runtime/cli/dist/bin.js'); if (kind === 'missing') await rm(path); else await writeFile(path, 'corrupt');
  await expect(prepareRuntime(f)).rejects.toMatchObject({ code: expect.stringMatching(/^DISTRIBUTION_/) });
  expect(await stat(join(f.projectRoot, '.designcanvas')).catch(() => null)).toBeNull();
});
it('accepts only its own explicitly selected source checkout and snapshots only sealed files', async () => {
  const { prepareRuntime } = await api(); const f = await fixture();
  await expect(prepareRuntime({ ...f, mode: 'source' })).rejects.toMatchObject({ code: 'DISTRIBUTION_SOURCE_REQUIRED' });
  const result = await prepareRuntime({ ...f, mode: 'source', skillRoot: resolve('.') });
  expect(await verifySkill(resolve(result.bin, '../../../..'))).toEqual(result.manifest);
  expect(result.project.root).toBe(await realpath(f.projectRoot)); expect(result.bin).not.toContain('/packages/cli/');
});

it('preserves a destination created while copying and refuses to publish into it', async () => {
  const { prepareRuntime } = await api(); const f = await fixture(); let once = false;
  await expect(prepareRuntime({ ...f, afterCopy: async () => {
    if (once) return; once = true; const path = join(f.cacheRoot, f.manifest.bundleDigest); await mkdir(path); await writeFile(join(path, 'user.txt'), 'keep replacement');
  } })).rejects.toMatchObject({ code: expect.stringMatching(/^DISTRIBUTION_/) });
  expect(await readFile(join(f.cacheRoot, f.manifest.bundleDigest, 'user.txt'), 'utf8')).toBe('keep replacement');
});
it('does not remove a replacement of its private staging directory on failure', async () => {
  const { prepareRuntime } = await api(); const f = await fixture(); let replacement = '';
  await expect(prepareRuntime({ ...f, afterCopy: async () => {
    replacement = join(f.cacheRoot, (await readdir(f.cacheRoot)).find(name => name.startsWith('.staging-'))!);
    await rename(replacement, replacement + '-displaced'); await mkdir(replacement); await writeFile(join(replacement, 'user.txt'), 'keep'); throw new Error('interrupted');
  } })).rejects.toMatchObject({ code: 'DISTRIBUTION_IO' });
  expect(await readFile(join(replacement, 'user.txt'), 'utf8')).toBe('keep');
});
function childPrepare(options: object, kill = false, helper = resolve('packages/cli/dist/bootstrap.mjs')): Promise<{ code: number | null; signal: string | null; stdout: string; stderr: string }> {
  return new Promise((done, reject) => {
    const child = spawn(process.execPath, [resolve('packages/cli/test/fixtures/cache-worker.mjs'), helper, JSON.stringify(options), kill ? 'kill' : 'run'], { stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = ''; let stderr = ''; child.stdout.on('data', value => { stdout += value; }); child.stderr.on('data', value => { stderr += value; });
    child.once('error', reject); child.once('exit', (code, signal) => done({ code, signal, stdout, stderr }));
  });
}
it('recovers exclusion after a real killed copier and never uses its partial tree', async () => {
  const f = await fixture(); const killed = await childPrepare(f, true); expect(killed.signal, killed.stderr).toBe('SIGKILL');
  expect(await stat(join(f.cacheRoot, f.manifest.bundleDigest)).catch(() => null)).toBeNull();
  const partials = (await readdir(f.cacheRoot)).filter(name => name.startsWith('.staging-')); expect(partials).toHaveLength(1);
  const workers = await Promise.all([childPrepare(f), childPrepare(f), childPrepare(f)]);
  for (const worker of workers) expect(worker.code, worker.stderr).toBe(0);
  expect(new Set(workers.map(worker => JSON.parse(worker.stdout).bin)).size).toBe(1);
  expect(await verifySkill(join(f.cacheRoot, f.manifest.bundleDigest))).toEqual(f.manifest);
  expect(await stat(join(f.cacheRoot, partials[0]!))).toBeTruthy();
});
it('requires the fixed helper during build verification, not only during preparation', async () => {
  const f = await fixture(); await rm(join(f.runtimeRoot, 'dist/bootstrap.mjs')); await rm(join(f.runtimeRoot, 'dist/bootstrap-runtime-modules.json'));
  const identity = { sourceRevision: f.manifest.sourceRevision, buildKind: f.manifest.buildKind };
  await expect(sealRuntime({ runtimeRoot: f.runtimeRoot, identity })).rejects.toMatchObject({ code: 'DISTRIBUTION_BOOTSTRAP_REQUIRED' });
});

it('atomically preserves an empty destination inserted at the final publication syscall', async () => {
  const { prepareRuntime } = await api(); const f = await fixture(); const destination = join(f.cacheRoot, f.manifest.bundleDigest); let replacementInode = 0;
  interceptPublisherBridge(async (operation, forward) => {
    if (operation.op === 'renameExclusive') { await mkdir(destination, { mode: 0o700 }); replacementInode = (await stat(destination)).ino; }
    return forward();
  });
  await expect(prepareRuntime(f)).rejects.toMatchObject({ code: 'DISTRIBUTION_CACHE_EXISTS' });
  expect((await stat(destination)).ino).toBe(replacementInode); expect(await readdir(destination)).toEqual([]);
});

it('runs the deployed helper and returned CLI using only the relocated installed package', async () => {
  const f = await fixture(); await rm(f.runtimeRoot, { recursive: true });
  const result = await childPrepare(f, false, join(f.skillRoot, 'runtime/cli/dist/bootstrap.mjs'));
  expect(result.code, result.stderr).toBe(0);
  const prepared = JSON.parse(result.stdout); const output = execFileSync(process.execPath, [prepared.bin, 'task', 'list', '--json'], { cwd: f.projectRoot, encoding: 'utf8', env: { ...process.env, DESIGNCANVAS_RUNTIME_ROOT: f.runtimeStateRoot } });
  expect(JSON.parse(output)).toMatchObject({ ok: true, data: [] });
});
it('shares sealed immutable bytes between independent explicit source checkouts without sharing project data', async () => {
  const f = await fixture(); const results = [];
  for (const name of ['source-a', 'source-b']) {
    const source = join(f.root, name); await mkdir(join(source, 'packages'), { recursive: true }); await cp(f.runtimeRoot, join(source, 'packages/cli'), { recursive: true }); await cp(join(f.runtimeRoot, 'dist/managed'), join(source, 'skills/design'), { recursive: true });
    await writeFile(join(source, 'package.json'), '{"name":"designcanvas","private":true,"workspaces":["packages/*"]}'); execFileSync('git', ['init', '-q', source]);
    const projectRoot = join(f.root, 'target-' + name); await mkdir(projectRoot);
    const result = await childPrepare({ ...f, skillRoot: source, projectRoot, mode: 'source' }, false, join(source, 'packages/cli/dist/bootstrap.mjs'));
    expect(result.code, result.stderr).toBe(0); results.push(JSON.parse(result.stdout));
  }
  expect(results[0].bin).toBe(results[1].bin); expect(results[0].project.projectHash).not.toBe(results[1].project.projectHash);
});
it('refuses a counterfeit source marker even next to a valid frozen package', async () => {
  const f = await fixture(); const source = join(f.root, 'counterfeit'); await mkdir(join(source, 'packages'), { recursive: true }); await cp(f.runtimeRoot, join(source, 'packages/cli'), { recursive: true }); await cp(join(f.runtimeRoot, 'dist/managed'), join(source, 'skills/design'), { recursive: true });
  await writeFile(join(source, 'package.json'), '{"name":"designcanvas","private":true,"workspaces":["packages/*"]}'); await writeFile(join(source, '.git'), 'not a checkout');
  const result = await childPrepare({ ...f, skillRoot: source, mode: 'source' }, false, join(source, 'packages/cli/dist/bootstrap.mjs'));
  expect(result.code).toBe(1); expect(result.stderr).toContain('DISTRIBUTION_SOURCE_REQUIRED');
  expect(await stat(join(f.projectRoot, '.designcanvas')).catch(() => null)).toBeNull();
});
it.each(['status', 'doctor', 'stop'].flatMap(command => ['legacy', 'mismatch'].map(kind => [command, kind])))('allows verified %s dispatch to a %s live service without preparing project metadata', async (command, kind) => {
  const { prepareRuntime } = await api();
  const s = await service({ executionIdentity: kind === 'legacy' ? {} : { runtimeDigest: 'f'.repeat(64), commandProtocolVersion: 1, releaseVersion: '0.1.0', sourceRevision: 'a'.repeat(40), buildKind: 'development' } });
  const f = await fixture(); await rm(join(s.project.dataRoot, 'project.json'));
  const result = await prepareRuntime({ ...f, projectRoot: s.project.root, runtimeStateRoot: s.project.runtimeRoot, command: command! });
  expect(result.project).toEqual(s.project); expect(await stat(join(s.project.dataRoot, 'project.json')).catch(() => null)).toBeNull();
});

it.each(['status ', 'doctor repair', 'stop-now', 'task create'])('does not grant a diagnostic bypass to %s', async command => {
  const { prepareRuntime } = await api(); const f = await fixture(); const s = await service({ executionIdentity: {} }); await rm(join(s.project.dataRoot, 'project.json'));
  await expect(prepareRuntime({ ...f, projectRoot: s.project.root, runtimeStateRoot: s.project.runtimeRoot, command })).rejects.toMatchObject({ code: 'RUNTIME_VERSION_MISMATCH' });
  expect(await stat(join(s.project.dataRoot, 'project.json')).catch(() => null)).toBeNull(); expect((await s.cli('/health')).status).toBe(200);
});
it('reuses a real live service across instruction-only bundles in the unchanged project lock namespace', async () => {
  const { prepareRuntime } = await api(); const { startServer, getRuntime, stopServer } = await import('../../server/src/runtime.js'); const f = await fixture(); const first = await prepareRuntime(f);
  const live = await startServer(first.project);
  try {
    await writeFile(join(f.runtimeRoot, 'dist/managed/SKILL.md'), 'Updated synthetic test instructions');
    const identity = { sourceRevision: 'b'.repeat(40), buildKind: 'development' as const }; await sealRuntime({ runtimeRoot: f.runtimeRoot, identity });
    const skillRoot = join(f.root, 'instructions-only'); await assembleSkill({ runtimeRoot: f.runtimeRoot, templateRoot: join(f.runtimeRoot, 'dist/managed'), destination: skillRoot, identity });
    const second = await prepareRuntime({ ...f, skillRoot });
    expect(second.bin).not.toBe(first.bin); expect(second.manifest.runtimeDigest).toBe(first.manifest.runtimeDigest);
    expect(second.project).toEqual(first.project); expect(await getRuntime(second.project)).toEqual(live);
  } finally { await stopServer(first.project); }
});

it('refreshes only current source instructions and workflow without rebuilding or changing live execution identity', async () => {
  const f = await fixture(); const source = join(f.root, 'refresh-source'); await mkdir(join(source, 'packages'), { recursive: true });
  await cp(f.runtimeRoot, join(source, 'packages/cli'), { recursive: true }); await cp(join(f.runtimeRoot, 'dist/managed'), join(source, 'skills/design'), { recursive: true });
  await writeFile(join(source, 'package.json'), '{"name":"designcanvas","private":true,"workspaces":["packages/*"]}'); execFileSync('git', ['init', '-q', source]);
  const args = { ...f, skillRoot: source, mode: 'source' }; const helper = join(source, 'packages/cli/dist/bootstrap.mjs');
  const firstResult = await childPrepare(args, false, helper); expect(firstResult.code, firstResult.stderr).toBe(0); const first = JSON.parse(firstResult.stdout);
  const { startServer, getRuntime, stopServer } = await import('../../server/src/runtime.js'); const live = await startServer(first.project);
  const frozenMetadata = await readFile(join(source, 'packages/cli/dist/runtime-identity.json'));
  try {
    await writeFile(join(source, 'skills/design/SKILL.md'), 'Changed synthetic source instructions');
    await writeFile(join(source, 'skills/design/scripts/workflow.mjs'), 'export const changedSyntheticWorkflow = true;');
    const secondResult = await childPrepare(args, false, helper); expect(secondResult.code, secondResult.stderr).toBe(0); const second = JSON.parse(secondResult.stdout);
    expect(second.manifest.bundleDigest).not.toBe(first.manifest.bundleDigest); expect(second.manifest.runtimeDigest).toBe(first.manifest.runtimeDigest);
    expect(await readFile(resolve(second.bin, '../../../../SKILL.md'), 'utf8')).toBe('Changed synthetic source instructions');
    expect(await readFile(resolve(second.bin, '../../../../scripts/workflow.mjs'), 'utf8')).toBe('export const changedSyntheticWorkflow = true;');
    expect(await getRuntime(second.project)).toEqual(live); expect(await readFile(join(source, 'packages/cli/dist/runtime-identity.json'))).toEqual(frozenMetadata);
    await writeFile(join(source, 'packages/cli/dist/bin.js'), 'changed execution must never be blessed');
    const damaged = await childPrepare(args, false, helper); expect(damaged.code).toBe(1); expect(damaged.stderr).toMatch(/DISTRIBUTION_(?:FROZEN_BYTES_CHANGED|RUNTIME_DIGEST)/);
    expect(await getRuntime(second.project)).toEqual(live);
  } finally { await stopServer(first.project); }
});

it('refuses linked source template ancestors instead of adopting bytes outside its checkout', async () => {
  const f = await fixture(); const source = join(f.root, 'linked-source'); await mkdir(join(source, 'packages'), { recursive: true }); await cp(f.runtimeRoot, join(source, 'packages/cli'), { recursive: true });
  const external = join(f.root, 'external-skill'); await cp(join(f.runtimeRoot, 'dist/managed'), join(external, 'design'), { recursive: true }); await symlink(external, join(source, 'skills'));
  await writeFile(join(source, 'package.json'), '{"name":"designcanvas","private":true,"workspaces":["packages/*"]}'); execFileSync('git', ['init', '-q', source]);
  const result = await childPrepare({ ...f, skillRoot: source, mode: 'source' }, false, join(source, 'packages/cli/dist/bootstrap.mjs'));
  expect(result.code).toBe(1); expect(result.stderr).toContain('DISTRIBUTION_SYMLINK'); expect(await stat(join(f.projectRoot, '.designcanvas')).catch(() => null)).toBeNull();
});

async function sandboxPrepare(deny: string, existingCache = false) {
  const f = await fixture();
  if (existingCache) await mkdir(join(f.root, 'Library/Caches/DesignCanvas/packages'), { recursive: true, mode: 0o700 });
  const env = { ...process.env, HOME: f.root, DESIGNCANVAS_RUNTIME_ROOT: f.runtimeStateRoot };
  const entry = join(f.skillRoot, 'scripts/designcanvas.mjs');
  const args = ['-p', '(version 1)(allow default)' + deny, process.execPath, entry, 'prepare', '--project', f.projectRoot, '--json'];
  const { status: code, stdout, stderr } = spawnSync('/usr/bin/sandbox-exec', args, { env, encoding: 'utf8', timeout: 10_000 });
  expect(stdout, stderr).not.toBe('');
  return { f, code, stderr, envelope: JSON.parse(stdout) };
}

it.runIf(process.platform === 'darwin').each([
  '(deny sysctl-read (sysctl-name "kern.bootsessionuuid"))',
  '(deny process-exec (literal "/usr/sbin/sysctl"))',
])('prepares an installed Skill with a restricted boot UUID under %s', async deny => {
  const { f, code, stderr, envelope } = await sandboxPrepare(deny);
  expect(code, stderr).toBe(0);
  expect(envelope).toMatchObject({ ok: true, data: { prepared: true } });
  expect(await stat(join(f.projectRoot, '.designcanvas/project.json'))).toBeTruthy();
});

it.runIf(process.platform === 'darwin')('reports a denied start-time probe through the installed Skill without preparing the project', async () => {
  const { f, code, stderr, envelope } = await sandboxPrepare('(deny process-exec (literal "/usr/bin/osascript"))');
  expect(code).toBe(1);
  expect(envelope.error).toMatchObject({ code: 'LOCK_IDENTITY_UNAVAILABLE', retryable: true, message: expect.stringMatching(/proc_pidinfo/) });
  expect(stderr).toContain(envelope.error.message);
  expect(stderr).not.toContain(f.root);
  expect(await stat(join(f.projectRoot, '.designcanvas')).catch(() => null)).toBeNull();
});

it.runIf(process.platform === 'darwin').each([false, true])('distinguishes private cache write denial from a process identity failure (existing cache: %s)', async existing => {
  const { f, code, stderr, envelope } = await sandboxPrepare('(deny file-write* (regex #"/Library/Caches/DesignCanvas(/|$)"))', existing);
  expect(code).toBe(1);
  expect(envelope.error).toMatchObject({ code: 'DISTRIBUTION_CACHE_PERMISSION', message: expect.stringMatching(/cache/) });
  expect(stderr).not.toContain(f.root);
  expect(await stat(join(f.projectRoot, '.designcanvas')).catch(() => null)).toBeNull();
});
