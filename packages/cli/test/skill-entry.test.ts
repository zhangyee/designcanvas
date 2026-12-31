import { execFileSync, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { cp, mkdir, mkdtemp, readFile, readdir, rm, writeFile, chmod } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { assembleSkill } from '../src/distribution/skill-bundle.js';
import { artboard, brief } from './cli-fixture.js';
const roots: string[] = [];
const skillEntryTimeout = process.env.CI ? 120_000 : 15_000;
afterEach(async () => { for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true }); });
async function fixture() {
  const root = await mkdtemp(join(tmpdir(), 'dc-entry-')); roots.push(root);
  const project = join(root, 'non node target 中文'); await mkdir(project);
  const runtime = join(root, 'package'); await mkdir(runtime);
  const identity = JSON.parse(await readFile('packages/cli/dist/runtime-identity.json', 'utf8'));
  for (const file of [...identity.files, { path: 'dist/runtime-identity.json' }]) { await mkdir(join(runtime, file.path, '..'), { recursive: true }); await cp(join('packages/cli', file.path), join(runtime, file.path)); }
  const skill = join(root, 'copied skill 中文');
  await assembleSkill({ runtimeRoot: runtime, templateRoot: join(runtime, 'dist/managed'), destination: skill, identity: { sourceRevision: identity.sourceRevision, buildKind: identity.buildKind } });
  return { root, project, skill };
}
function run(script: string, project: string, root: string, args: string[], input?: string, extraEnv: NodeJS.ProcessEnv = {}) {
  return new Promise<{ code: number | null; stdout: string; stderr: string }>((done, reject) => {
    const child = spawn(process.execPath, [script, ...args, '--project', project, '--json'], { cwd: project, env: { ...process.env, HOME: join(root, 'home'), DESIGNCANVAS_RUNTIME_ROOT: join(root, 'state'), ORCA_CLI_COMMAND: join(root, 'missing-orca'), ...extraEnv }, stdio: ['pipe', 'pipe', 'pipe'] });
    let stdout = ''; let stderr = ''; child.stdout.on('data', b => stdout += b); child.stderr.on('data', b => stderr += b); child.on('error', reject);
    child.stdin.on('error', e => { if ((e as NodeJS.ErrnoException).code !== 'EPIPE') reject(e); });
    child.on('close', code => done({ code, stdout, stderr })); child.stdin.end(input);
  });
}
function loadedScript(mode: string, skill: string) { return mode === 'source' ? resolve('skills/design/scripts/designcanvas.mjs') : join(skill, 'scripts/designcanvas.mjs'); }
function fakeOrca(f: { root: string; project: string }): NodeJS.ProcessEnv {
  return { ORCA_CLI_COMMAND: resolve('packages/cli/test/fixtures/fake-orca.mjs'), FAKE_ORCA_PROJECT: f.project, FAKE_ORCA_LOG: join(f.root, 'orca.jsonl'), FAKE_ORCA_MODE: 'create', FAKE_ORCA_REDEEM: '1' };
}
it.each(['source', 'copied'].flatMap(mode => [false, true].map(confirmed => ({ mode, confirmed }))))('keeps an empty $mode Skill task in conversation (confirmed=$confirmed) without starting Studio', async ({ mode, confirmed }) => {
  const f = await fixture(); const script = loadedScript(mode, f.skill); const env = fakeOrca(f);
  const call = (args: string[], input?: unknown) => run(script, f.project, f.root, args, input === undefined ? undefined : JSON.stringify(input), env);
  const created = await call(['task', 'create', '--input', '-'], { schemaVersion: 1, name: 'Synthetic brief review' });
  expect(created.code, created.stderr).toBe(0); const taskId = JSON.parse(created.stdout).data.taskId;
  try {
    const saved = await call(['brief', 'set', '--input', '-'], { schemaVersion: 1, taskId, baseTaskRevision: 0, brief: { ...brief, confirmed } });
    expect(saved.code, saved.stderr).toBe(0);
    // Both task transports reach the real CLI parser through the loaded wrapper.
    const opened = mode === 'source' ? await call(['open', '--task', taskId]) : await call(['--input', '-', 'open'], { schemaVersion: 1, taskId });
    expect(opened.code, opened.stdout + opened.stderr).toBe(1);
    expect(JSON.parse(opened.stdout)).toMatchObject({ schemaVersion: 1, ok: false, error: { code: 'DESIGN_NOT_READY', message: expect.stringMatching(/conversation/i) } });
    expect(JSON.parse(opened.stdout).error.message).toMatch(/brief.*confirm|confirm.*brief/i);
    expect(JSON.parse(opened.stdout).error.message).toMatch(/generat/i);
    expect(opened.stdout.trim().split('\n')).toHaveLength(1);
    expect(opened.stdout + opened.stderr).not.toMatch(/127\.0\.0\.1|https?:\/\/|cli-token|openToken/);
    expect(await readFile(join(f.root, 'orca.jsonl'), 'utf8').catch(() => null)).toBeNull();
    const status = await call(['status']);
    expect(JSON.parse(status.stdout).data).toEqual({ schemaVersion: 1, running: false, port: null, tasks: [] });
  } finally { await call(['stop']); }
}, skillEntryTimeout);
it.each(['source', 'copied'])('opens saved partial successes through the %s Skill and reopens after an unconfirmed brief edit', async mode => {
  const f = await fixture(); const script = loadedScript(mode, f.skill); const env = fakeOrca(f);
  const call = (args: string[], input?: unknown) => run(script, f.project, f.root, args, input === undefined ? undefined : JSON.stringify(input), env);
  const taskId = JSON.parse((await call(['task', 'create', '--input', '-'], { schemaVersion: 1, name: 'Synthetic generated design' })).stdout).data.taskId;
  try {
    expect((await call(['brief', 'set', '--input', '-'], { schemaVersion: 1, taskId, baseTaskRevision: 0, brief: { ...brief, confirmed: true } })).code).toBe(0);
    const variant = await call(['variant', 'create', '--input', '-'], { schemaVersion: 1, taskId, baseTaskRevision: 1 });
    expect(variant.code, variant.stderr).toBe(0); const variantId = JSON.parse(variant.stdout).data.id;
    const generated = await call(['artboard', 'create', '--input', '-'], { schemaVersion: 1, taskId, baseTaskRevision: 2, variantId, artboards: [artboard(), { ...artboard('Invalid board'), width: 0 }] });
    expect(generated.code).toBe(1); expect(JSON.parse(generated.stdout).error.code).toBe('PARTIAL_FAILURE');
    const boards = await call(['artboard', 'list', '--task', taskId]); expect(JSON.parse(boards.stdout).data).toHaveLength(1);
    const opened = await call(['open', '--task', taskId]);
    expect(opened.code, opened.stdout + opened.stderr).toBe(0);
    expect(JSON.parse(opened.stdout).data).toMatchObject({ taskId, browserPageId: 'page-1', reused: false });
    expect((await call(['brief', 'set', '--input', '-'], { schemaVersion: 1, taskId, baseTaskRevision: 3, brief: { ...brief, goal: 'Updated design request' } })).code).toBe(0);
    const reopened = await call(['--input', '-', 'open'], { schemaVersion: 1, taskId });
    expect(reopened.code, reopened.stdout + reopened.stderr).toBe(0); expect(JSON.parse(reopened.stdout).data).toMatchObject({ taskId, reused: true });
    expect(opened.stdout + opened.stderr + reopened.stdout + reopened.stderr).not.toMatch(/127\.0\.0\.1|https?:\/\/|cli-token|openToken/);
    const browser = JSON.parse(await readFile(join(f.root, 'orca.jsonl.state'), 'utf8'));
    expect(browser.redemption).toEqual({ status: 303, replayStatus: 401 });
  } finally { await call(['stop']); }
}, skillEntryTimeout);
it.each(['source', 'copied'].flatMap(mode => ['text', 'note'].map(type => ({ mode, type }))))('opens $type canvas content through the $mode Skill without artboards', async ({ mode, type }) => {
  const f = await fixture(); const script = loadedScript(mode, f.skill); const env = fakeOrca(f);
  const call = (args: string[], input?: unknown) => run(script, f.project, f.root, args, input === undefined ? undefined : JSON.stringify(input), env);
  const taskId = JSON.parse((await call(['task', 'create', '--input', '-'], { schemaVersion: 1, name: 'Synthetic canvas content' })).stdout).data.taskId;
  try {
    const saved = await call(['transaction', 'apply', '--input', '-'], { schemaVersion: 1, taskId, baseTaskRevision: 0, operations: [{ type: 'canvas.item.create', item: { id: randomUUID(), type, x: 0, y: 0, width: 240, text: 'Existing design content', style: { fontSize: 16, fontWeight: 'normal', color: '#222222', lineHeight: 1.5 } } }] });
    expect(saved.code, saved.stderr).toBe(0);
    const opened = await call(['open', '--task', taskId]); expect(opened.code, opened.stdout + opened.stderr).toBe(0);
    expect(JSON.parse(opened.stdout).data.taskId).toBe(taskId);
  } finally { await call(['stop']); }
}, skillEntryTimeout);
it.each(['source', 'copied'])('preserves future-schema read-only reopening through the %s Skill', async mode => {
  const f = await fixture(); const script = loadedScript(mode, f.skill); const env = fakeOrca(f);
  const created = await run(script, f.project, f.root, ['task', 'create', '--input', '-'], '{"schemaVersion":1,"name":"Synthetic future task"}', env);
  expect(created.code, created.stderr).toBe(0); const taskId = JSON.parse(created.stdout).data.taskId;
  const path = join(f.project, '.designcanvas/tasks', taskId, 'task.json');
  const futureBytes = JSON.stringify({ ...JSON.parse(await readFile(path, 'utf8')), schemaVersion: 2, futureDesignContent: ['opaque content'] }, null, 3);
  await writeFile(path, futureBytes);
  try {
    const opened = await run(script, f.project, f.root, ['open', '--task', taskId], undefined, env);
    expect(opened.code, opened.stdout + opened.stderr).toBe(0);
    const shown = await run(script, f.project, f.root, ['task', 'show', '--task', taskId], undefined, env);
    expect(JSON.parse(shown.stdout).data).toMatchObject({ schemaVersion: 2, readOnly: true });
    expect(await readFile(path, 'utf8')).toBe(futureBytes);
  } finally { await run(script, f.project, f.root, ['stop'], undefined, env); }
}, skillEntryTimeout);
it('leaves direct low-level CLI empty-canvas opening available', async () => {
  const f = await fixture(); const script = join(f.root, 'package/dist/bin.js'); const env = { ...fakeOrca(f), DESIGNCANVAS_SKILL_ENTRY: undefined };
  expect((await run(loadedScript('source', f.skill), f.project, f.root, ['prepare'])).code).toBe(0);
  const created = await run(script, f.project, f.root, ['task', 'create', '--input', '-'], '{"schemaVersion":1,"name":"Synthetic low-level open"}', env);
  expect(created.code, created.stderr).toBe(0); const taskId = JSON.parse(created.stdout).data.taskId;
  try {
    const opened = await run(script, f.project, f.root, ['open', '--task', taskId], undefined, env);
    expect(opened.code, opened.stdout + opened.stderr).toBe(0); expect(JSON.parse(opened.stdout).data.taskId).toBe(taskId);
  } finally { await run(script, f.project, f.root, ['stop'], undefined, env); }
}, skillEntryTimeout);
it.each(['source', 'copied'])('cold starts %s loaded Skill without a project package, link or manual init', async mode => {
  const f = await fixture(); const script = mode === 'source' ? resolve('skills/design/scripts/designcanvas.mjs') : join(f.skill, 'scripts/designcanvas.mjs');
  const prepared = await run(script, f.project, f.root, ['prepare']);
  expect(prepared.code, prepared.stderr).toBe(0); expect(JSON.parse(prepared.stdout)).toMatchObject({ ok: true, data: { prepared: true, mode: mode === 'source' ? 'source' : 'installed', buildKind: mode === 'source' ? 'development' : JSON.parse(await readFile(join(f.skill, 'bundle.json'), 'utf8')).buildKind, sourceRevision: expect.stringMatching(/^[a-f0-9]{40}$/) } }); expect(prepared.stderr).toBe('');
  const created = await run(script, f.project, f.root, ['--input', '-', 'task', 'create'], '{"schemaVersion":1,"name":"Synthetic entry test"}');
  expect(created.code, created.stderr).toBe(0); expect(JSON.parse(created.stdout).data.taskId).toMatch(/^[a-f0-9-]{36}$/); expect(created.stdout.trim().split('\n')).toHaveLength(1);
  expect((await readdir(f.project)).sort()).toEqual(['.designcanvas']);
  expect(await readFile(join(f.skill, 'references/cli-contract.md'), 'utf8')).toContain('schemaVersion');
});
it('prepares the GitHub Skill with the pinned npm package in a clean project', async () => {
  const f = await fixture();
  const skill = join(f.root, 'home/.agents/skills/design');
  await cp('skills/design', skill, { recursive: true });
  const packed = JSON.parse(execFileSync('npm', ['pack', '--workspace', 'designcanvas-cli', '--ignore-scripts', '--json', '--pack-destination', f.root], { encoding: 'utf8' }));
  const tarball = join(f.root, packed[0].filename);
  const bin = join(f.root, 'bin');
  await mkdir(bin);
  await writeFile(join(bin, 'npm'), `#!${process.execPath}
const { spawnSync } = require('node:child_process');
const args = process.argv.slice(2);
const pin = args.indexOf('--package=designcanvas-cli@' + ${JSON.stringify(packed[0].version)});
if (pin < 0 || !args.includes('--ignore-scripts')) process.exit(1);
args[pin] = '--package=' + ${JSON.stringify(tarball)};
process.exit(spawnSync('npm', args, { stdio: 'inherit', env: { ...process.env, PATH: ${JSON.stringify(process.env.PATH)}, npm_config_cache: ${JSON.stringify(join(f.root, 'npm-cache'))} } }).status ?? 1);
`, { mode: 0o700 });
  const env = { PATH: `${bin}:${process.env.PATH}` };
  const script = join(skill, 'scripts/designcanvas.mjs');
  const prepared = await run(script, f.project, f.root, ['prepare'], undefined, env);
  expect(prepared.code, prepared.stdout + prepared.stderr).toBe(0);
  expect(JSON.parse(prepared.stdout)).toMatchObject({ ok: true, data: { prepared: true, releaseVersion: packed[0].version } });
  const created = await run(script, f.project, f.root, ['task', 'create', '--input', '-'], '{"schemaVersion":1,"name":"GitHub install"}', env);
  expect(created.code, created.stdout + created.stderr).toBe(0);
  expect(JSON.parse(created.stdout).data.taskId).toMatch(/^[a-f0-9-]{36}$/);
  expect(await readdir(f.project)).toEqual(['.designcanvas']);
}, process.env.CI ? undefined : 30_000);
it('refuses changed helper before importing it and never falls back from incomplete copied payload', async () => {
  const f = await fixture(); const helper = join(f.skill, 'runtime/cli/dist/bootstrap.mjs');
  await writeFile(helper, 'process.stdout.write("UNVERIFIED_HELPER_EXECUTED");');
  const damaged = await run(join(f.skill, 'scripts/designcanvas.mjs'), f.project, f.root, ['prepare']);
  expect(damaged.code).toBe(1); expect(damaged.stdout).not.toContain('UNVERIFIED_HELPER_EXECUTED'); expect(JSON.parse(damaged.stdout).error.code).toMatch(/^DISTRIBUTION_/); expect(await readdir(f.project)).toEqual([]);
});
it('passes a large stdin stream to the real bounded CLI parser', async () => {
  const f = await fixture(); const result = await run(join(f.skill, 'scripts/designcanvas.mjs'), f.project, f.root, ['task', 'create', '--input', '-'], '{"schemaVersion":1,"name":"Synthetic stream","padding":"' + 'x'.repeat(20 * 1024 * 1024) + '"}');
  expect(result.code).toBe(1); expect(JSON.parse(result.stdout).error.code).toBe('INVALID_INPUT'); expect(result.stderr).not.toMatch(/token|padding|xxxx/);
});
it('refreshes source prose and workflow at the next actual entry call without rebuilding execution', async () => {
  const f = await fixture(); const source = join(f.root, 'source checkout'); await mkdir(join(source, 'packages'), { recursive: true });
  await cp(join(f.root, 'package'), join(source, 'packages/cli'), { recursive: true }); await cp(join(f.root, 'package/dist/managed'), join(source, 'skills/design'), { recursive: true });
  await writeFile(join(source, 'package.json'), '{"name":"designcanvas","private":true,"workspaces":["packages/*"]}');
  const { execFileSync } = await import('node:child_process'); execFileSync('git', ['init', '-q', source]);
  const script = join(source, 'skills/design/scripts/designcanvas.mjs');
  const first = await run(script, f.project, f.root, ['prepare']); expect(first.code, first.stderr).toBe(0);
  await writeFile(join(source, 'skills/design/SKILL.md'), 'Synthetic source reload instructions');
  await writeFile(join(source, 'skills/design/scripts/workflow.mjs'), 'export const syntheticReload = true;');
  const second = await run(script, f.project, f.root, ['prepare']); expect(second.code, second.stderr).toBe(0);
  expect(JSON.parse(second.stdout).data.bundleDigest).not.toBe(JSON.parse(first.stdout).data.bundleDigest); expect(JSON.parse(second.stdout).data.runtimeDigest).toBe(JSON.parse(first.stdout).data.runtimeDigest);
  const copied = await run(join(f.skill, 'scripts/designcanvas.mjs'), f.project, f.root, ['prepare']); expect(copied.code, copied.stderr).toBe(0);
  expect(JSON.parse(copied.stdout).data.runtimeDigest).toBe(JSON.parse(first.stdout).data.runtimeDigest);
  expect(await readFile(join(f.skill, 'SKILL.md'), 'utf8')).not.toBe('Synthetic source reload instructions');
  await writeFile(join(source, 'packages/cli/dist/bin.js'), 'Unbuilt execution change must fail');
  const changedExecution = await run(script, f.project, f.root, ['prepare']); expect(changedExecution.code).toBe(1); expect(JSON.parse(changedExecution.stdout).error.code).toMatch(/^DISTRIBUTION_/);
});
it.each(['runtime/cli/dist/bin.js', 'runtime/cli/dist/bootstrap.mjs', 'bundle.json'])('fails closed when a copied Skill lacks %s', async path => {
  const f = await fixture(); await rm(join(f.skill, path));
  const result = await run(join(f.skill, 'scripts/designcanvas.mjs'), f.project, f.root, ['prepare']);
  expect(result.code).toBe(1); expect(JSON.parse(result.stdout).ok).toBe(false); expect(result.stderr).not.toBe(''); expect(await readdir(f.project)).toEqual([]);
});
it('parses option values before forwarding exact diagnostic names without preparing a cold target', async () => {
  const f = await fixture(); const result = await run(join(f.skill, 'scripts/designcanvas.mjs'), f.project, f.root, ['--input', '-', 'status'], '{"schemaVersion":1}');
  expect(result.code).toBe(1); expect(JSON.parse(result.stdout)).toMatchObject({ ok: false, error: { code: 'PROJECT_NOT_INITIALIZED' } }); expect(await readdir(f.project)).toEqual([]);
});
it('reports missing Orca actionably only when opening and never prints a navigation credential', async () => {
  const f = await fixture(); const script = join(f.skill, 'scripts/designcanvas.mjs');
  const created = await run(script, f.project, f.root, ['task', 'create', '--input', '-'], '{"schemaVersion":1,"name":"Synthetic missing host"}');
  expect(created.code, created.stderr).toBe(0); const id = JSON.parse(created.stdout).data.taskId;
  const saved = await run(script, f.project, f.root, ['transaction', 'apply', '--input', '-'], JSON.stringify({ schemaVersion: 1, taskId: id, baseTaskRevision: 0, operations: [{ type: 'canvas.item.create', item: { id: randomUUID(), type: 'note', x: 0, y: 0, width: 240, text: 'Ready content', style: { fontSize: 16, fontWeight: 'normal', color: '#222222', lineHeight: 1.5 } } }] }));
  expect(saved.code, saved.stderr).toBe(0);
  try {
    const opened = await run(script, f.project, f.root, ['open', '--task', id]);
    expect(opened.code).toBe(1); expect(JSON.parse(opened.stdout).error.code).toMatch(/^ORCA_/); expect(opened.stdout + opened.stderr).not.toMatch(/127\.0\.0\.1|https?:\/\/|cli-token|openToken/);
  } finally { await run(script, f.project, f.root, ['stop']); }
});
const piModule = process.env.DESIGNCANVAS_PI_MODULE;
it.skipIf(!piModule)('discovers exactly one usable design Skill from the repository root through the real Pi loader', async () => {
  const { loadSkillsFromDir } = await import(/* @vite-ignore */ piModule!);
  const loaded = loadSkillsFromDir({ dir: resolve('.'), source: 'path' });
  expect(loaded.diagnostics).toEqual([]); expect(loaded.skills).toHaveLength(1);
  expect(loaded.skills[0]).toMatchObject({ name: 'design', filePath: resolve('skills/design/SKILL.md') });
});
it('packaged compatibility init installs a complete root whose actual entry cold starts another project', async () => {
  const f = await fixture(); const init = await run(join(f.root, 'package/dist/bin.js'), f.project, f.root, ['init']); expect(init.code, init.stderr).toBe(0);
  const { verifySkill } = await import('../src/distribution/skill-bundle.js'); const installed = join(f.project, '.agents/skills/designcanvas'); await verifySkill(installed);
  const other = join(f.root, 'second non node target'); await mkdir(other);
  const result = await run(join(installed, 'scripts/designcanvas.mjs'), other, f.root, ['prepare']); expect(result.code, result.stderr).toBe(0); expect(JSON.parse(result.stdout).ok).toBe(true);
  expect(await readdir(other)).toEqual(['.designcanvas']);
});

it('reports cache permission failure actionably and leaves the target untouched', async () => {
  const f = await fixture(); const home = join(f.root, 'home'); await mkdir(home); await chmod(home, 0o500);
  try {
    const result = await run(resolve('skills/design/scripts/designcanvas.mjs'), f.project, f.root, ['prepare']);
    expect(result.code).toBe(1); expect(JSON.parse(result.stdout).error.message).toContain('permissions'); expect(await readdir(f.project)).toEqual([]);
  } finally { await chmod(home, 0o700); }
});
it('reports unsupported Node before importing a runtime or touching a target', async () => {
  const f = await fixture(); const shim = join(f.root, 'synthetic-old-node.mjs'); await writeFile(shim, 'Object.defineProperty(process.versions,"node",{value:"22.11.0"});');
  const { spawnSync } = await import('node:child_process');
  const result = spawnSync(process.execPath, ['--import', shim, resolve('skills/design/scripts/designcanvas.mjs'), 'prepare', '--project', f.project, '--json'], { encoding: 'utf8' });
  expect(result.status).toBe(1); expect(JSON.parse(result.stdout)).toMatchObject({ ok: false, error: { code: 'NODE_VERSION_UNSUPPORTED', message: expect.stringContaining('>=22.12') } }); expect(await readdir(f.project)).toEqual([]);
});
it('keeps a complete copied Skill in installed mode even at a source-shaped path', async () => {
  const f = await fixture(); const lookalike = join(f.root, 'source shaped'); const installed = join(lookalike, 'skills/design');
  await mkdir(join(lookalike, 'skills'), { recursive: true }); await cp(f.skill, installed, { recursive: true });
  await writeFile(join(lookalike, 'package.json'), '{"name":"designcanvas","private":true,"workspaces":["packages/*"]}');
  const result = await run(join(installed, 'scripts/designcanvas.mjs'), f.project, f.root, ['prepare']); expect(result.code, result.stderr).toBe(0); expect(JSON.parse(result.stdout).data.mode).toBe('installed');
  await rm(join(installed, 'bundle.json')); await rm(join(f.project, '.designcanvas'), { recursive: true });
  const incomplete = await run(join(installed, 'scripts/designcanvas.mjs'), f.project, f.root, ['prepare']); expect(incomplete.code).toBe(1); expect(await readdir(f.project)).toEqual([]);
});
it('identifies a packaged CLI by its own location even under a private parent named designcanvas', async () => {
  const f = await fixture(); const parent = join(f.root, 'same named app'); const installed = join(parent, 'node_modules/designcanvas-cli');
  await mkdir(join(parent, 'node_modules'), { recursive: true }); await cp(join(f.root, 'package'), installed, { recursive: true });
  await writeFile(join(parent, 'package.json'), '{"name":"designcanvas","private":true,"workspaces":["packages/*"]}');
  const result = await run(join(installed, 'dist/bin.js'), f.project, f.root, ['init']); expect(result.code, result.stderr).toBe(0);
  await writeFile(join(parent, 'package.json'), 'unrelated invalid application metadata'); const second = join(f.root, 'other target'); await mkdir(second);
  const independent = await run(join(installed, 'dist/bin.js'), second, f.root, ['init']); expect(independent.code, independent.stderr).toBe(0);
});

it('runs a complete moved copy with npm npx global CLI git and original runtime unavailable and preserves protected project bytes', async () => {
  const f = await fixture(); const moved = join(f.root, 'moved complete Skill 中文'); await cp(f.skill, moved, { recursive: true }); await rm(f.skill, { recursive: true }); await rm(join(f.root, 'package'), { recursive: true });
  const bin = join(f.root, 'blocked commands'); await mkdir(bin); const calls = join(f.root, 'forbidden-calls');
  for(const name of ['npm', 'npx', 'designcanvas-cli']) await writeFile(join(bin, name), '#!/bin/sh\necho forbidden >> "' + calls + '"\nexit 91\n', {mode: 0o700});
  const protectedFiles = ['package.json', 'package-lock.json', 'AGENTS.md', 'design.md', 'tokens.css', 'application.ts'];
  for(const path of protectedFiles) await writeFile(join(f.project, path), 'synthetic protected bytes ' + path);
  const result = await run(join(moved,'scripts/designcanvas.mjs'), f.project, f.root, ['prepare'], undefined, { PATH: bin, DESIGNCANVAS_DEV_ASSETS: '' });
  expect(result.code, result.stderr).toBe(0); expect(JSON.parse(result.stdout).data).toMatchObject({mode:'installed', prepared:true});
  for(const path of protectedFiles) expect(await readFile(join(f.project,path),'utf8')).toBe('synthetic protected bytes ' + path);
  expect(await readFile(calls,'utf8').catch(() => null)).toBeNull();
  expect((await readdir(f.project)).sort()).toEqual(['.designcanvas',...protectedFiles].sort());
  await rm(join(moved,'runtime/cli/dist/managed/references/first-use.md'));
  const missing = await run(join(moved,'scripts/designcanvas.mjs'), f.project, f.root, ['prepare'], undefined, { PATH: bin });
  expect(missing.code).toBe(1); expect(JSON.parse(missing.stdout).error.code).toMatch(/^DISTRIBUTION_/); expect(await readFile(calls,'utf8').catch(() => null)).toBeNull();
});
