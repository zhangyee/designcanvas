import { lstat, mkdir, readFile, readdir, realpath, rename, symlink, writeFile, unlink, cp } from 'node:fs/promises';
import { spawn, spawnSync } from 'node:child_process';
import { join, resolve } from 'node:path';
import { expect, it, vi } from 'vitest';
import { openProject } from '@designcanvas/core';
import { manageSkill } from '../src/commands/skill.js';
import { bundleDigest, canonicalJSON, runtimeDigest, sha256, webkitCapturePath, type DistributionManifestV1, type RuntimeIdentityV1 } from '../src/distribution/manifest.js';
import { fixture } from './cli-fixture.js';

vi.setConfig({ testTimeout: process.env.CI ? 120_000 : 30_000 });
const completeEntries = ['.designcanvas-receipt', 'designcanvas'];
const destination = (project: string) => join(project, '.agents/skills/designcanvas');

async function crash(project: string, runtime: string, mode: string) {
  return new Promise<NodeJS.Signals | null>((done, reject) => {
    const child = spawn(process.execPath, ['--import', resolve('packages/cli/test/fixtures/skill-crash.mjs'), resolve('packages/cli/dist/bin.js'), 'skill', 'upgrade', '--json'], { cwd: project, env: { ...process.env, DESIGNCANVAS_RUNTIME_ROOT: runtime, SKILL_TEST_CRASH: mode }, stdio: 'ignore' });
    child.on('error', reject); child.on('close', (_code, signal) => done(signal));
  });
}

it('init installs /design, preserves AGENTS.md, and customized installed bytes are preserved by both install and upgrade', async () => {
  const { project, cli } = await fixture();
  await writeFile(join(project, 'AGENTS.md'), 'Project rules\n');
  expect((await cli(['init'])).exitCode).toBe(0);
  const skill = join(destination(project), 'SKILL.md');
  expect(await readFile(skill, 'utf8')).toContain('name: design');
  await writeFile(skill, 'local change');
  for (const action of ['install', 'upgrade']) expect((await cli(['skill', action])).envelope).toMatchObject({ ok: false, error: { code: 'UNSAFE_SKILL_PATH' } });
  expect(await readFile(skill, 'utf8')).toBe('local change');
  expect(await readFile(join(project, 'AGENTS.md'), 'utf8')).toBe('Project rules\n');
  expect((await readdir(join(project, '.agents/skills'))).sort()).toEqual(completeEntries);
});

it('installs without canonical initialization and emits one JSON envelope', async () => {
  const { project, cli } = await fixture();
  const result = await cli(['skill', 'install']);
  expect(result.exitCode).toBe(0);
  expect(result.stdout.trim().split('\n')).toHaveLength(1);
  expect(result.stderr).toBe('');
  expect(await readFile(join(destination(project), 'references/brief-template.md'), 'utf8')).toContain('goal');
  await expect(lstat(join(project, '.designcanvas'))).rejects.toMatchObject({ code: 'ENOENT' });
});

it('upgrades a proven 0.2.0 development Skill from before the WebKit helper was packaged', async () => {
  const { project, cli } = await fixture();
  expect((await cli(['skill', 'install'])).exitCode).toBe(0);
  const skill = destination(project);
  const before = join(skill, 'runtime/cli', webkitCapturePath);
  const version = '0.2.0';
  const packagePath = 'runtime/cli/package.json';
  const identityPath = 'runtime/cli/dist/runtime-identity.json';
  const runtime: RuntimeIdentityV1<typeof version> = { ...JSON.parse(await readFile(join(skill, identityPath), 'utf8')), releaseVersion: version };
  const bundle: DistributionManifestV1<typeof version> = { ...JSON.parse(await readFile(join(skill, 'bundle.json'), 'utf8')), releaseVersion: version };
  const metadata = JSON.parse(await readFile(join(skill, packagePath), 'utf8'));
  const packageBytes = Buffer.from(JSON.stringify({ ...metadata, version }) + '\n');
  await writeFile(join(skill, packagePath), packageBytes);
  await unlink(before);
  const packageEntry = { size: packageBytes.length, sha256: sha256(packageBytes) };
  runtime.files = runtime.files.filter(file => file.path !== webkitCapturePath)
    .map(file => file.path === 'package.json' ? { ...file, ...packageEntry } : file);
  runtime.runtimeDigest = runtimeDigest(runtime.files);
  const identityBytes = Buffer.from(canonicalJSON(runtime) + '\n');
  await writeFile(join(skill, identityPath), identityBytes);
  bundle.files = bundle.files.filter(file => file.path !== 'runtime/cli/' + webkitCapturePath)
    .map(file => file.path === packagePath ? { ...file, ...packageEntry } : file)
    .map(file => file.path === identityPath ? { ...file, size: identityBytes.length, sha256: sha256(identityBytes) } : file);
  bundle.runtimeDigest = runtime.runtimeDigest;
  bundle.bundleDigest = bundleDigest({ sourceRevision: bundle.sourceRevision, buildKind: bundle.buildKind }, bundle.runtimeDigest, bundle.files, version);
  const bundleBytes = Buffer.from(canonicalJSON(bundle) + '\n');
  await writeFile(join(skill, 'bundle.json'), bundleBytes);
  const receiptPath = join(project, '.agents/skills/.designcanvas-receipt');
  const receipt = JSON.parse(await readFile(receiptPath, 'utf8'));
  await writeFile(receiptPath, JSON.stringify({ ...receipt, manifest: bundle, files: ['bundle.json', ...bundle.files.map(file => file.path)], bundleSha256: sha256(bundleBytes) }));
  const result = await cli(['skill', 'upgrade']);
  expect(result.envelope, result.stdout + result.stderr).toMatchObject({ ok: true, data: { changed: true } });
  expect(JSON.parse(await readFile(join(skill, 'bundle.json'), 'utf8')).releaseVersion).toBe('0.1.0');
  expect((await lstat(before)).mode & 0o100).toBe(0o100);
});

it('links only to an explicit external test project and unlink restores copied files', async () => {
  const { project, cli } = await fixture();
  expect((await cli(['skill', 'link'])).envelope).toMatchObject({ ok: false, error: { code: 'INVALID_INPUT' } });
  expect((await cli(['skill', 'link'], { schemaVersion: 1, targetProject: resolve('.') })).exitCode).not.toBe(0);
  expect((await cli(['skill', 'link'], { schemaVersion: 1, targetProject: `${project}/../project` })).exitCode).not.toBe(0);
  const linked = await cli(['skill', 'link'], { schemaVersion: 1, targetProject: project });
  expect(linked.exitCode).toBe(0);
  const skill = join(destination(project), 'SKILL.md');
  expect(await realpath(skill)).toBe(await realpath('skills/design/SKILL.md'));
  expect((await cli(['skill', 'unlink'])).exitCode).toBe(0);
  expect((await lstat(skill)).isSymbolicLink()).toBe(false);
  expect(await readFile(skill, 'utf8')).toContain('name: design');
  expect((await readdir(join(project, '.agents/skills'))).sort()).toEqual(completeEntries);
});

it('links the canonical Skill from a private source checkout without an obsolete skill workspace', async () => {
  const { root, project, runtime } = await fixture();
  const source = join(root, 'source');
  await mkdir(source, { mode: 0o700 });
  await mkdir(join(source, 'packages/cli/dist'), { recursive: true });
  await mkdir(join(source, 'skills'));
  await cp(resolve('package.json'), join(source, 'package.json'));
  await cp(resolve('packages/cli/package.json'), join(source, 'packages/cli/package.json'));
  await cp(resolve('packages/cli/dist/bin.js'), join(source, 'packages/cli/dist/bin.js'));
  await cp(resolve('skills/design'), join(source, 'skills/design'), { recursive: true });
  const link = (targetProject: string) => spawnSync(process.execPath, [join(source, 'packages/cli/dist/bin.js'), 'skill', 'link', '--json', '--input', '-'], {
    cwd: project, env: { ...process.env, DESIGNCANVAS_RUNTIME_ROOT: runtime },
    input: JSON.stringify({ schemaVersion: 1, targetProject }), encoding: 'utf8',
  });
  const linked = link(project);
  expect(linked.status, linked.stdout + linked.stderr).toBe(0);
  const skill = join(destination(project), 'SKILL.md');
  expect((await lstat(skill)).isSymbolicLink()).toBe(true);
  expect(await realpath(skill)).toBe(await realpath(join(source, 'skills/design/SKILL.md')));
  expect(await readFile(skill)).toEqual(await readFile(join(source, 'skills/design/SKILL.md')));
  const rejected = link(source);
  expect(rejected.status).toBe(1);
  expect(JSON.parse(rejected.stdout)).toMatchObject({ ok: false, error: { code: 'INVALID_INPUT' } });
  await expect(lstat(join(source, '.agents'))).rejects.toMatchObject({ code: 'ENOENT' });
});

it('rejects unmanaged directories, unknown files, and symlink escapes without changing either target', async () => {
  for (const attack of ['unmanaged', 'extra', 'parent-link', 'destination-link', 'file-link']) {
    const { project, root, cli } = await fixture();
    const outside = join(root, 'outside'); await mkdir(outside);
    await writeFile(join(outside, 'SKILL.md'), 'user data');
    if (attack === 'parent-link') await symlink(outside, join(project, '.agents'));
    else if (attack === 'destination-link') {
      await mkdir(join(project, '.agents/skills'), { recursive: true });
      await symlink(outside, destination(project));
    } else if (attack === 'unmanaged') {
      await mkdir(destination(project), { recursive: true });
      await writeFile(join(destination(project), 'SKILL.md'), 'user skill');
    } else {
      expect((await cli(['skill', 'install'])).exitCode).toBe(0);
      if (attack === 'extra') await writeFile(join(destination(project), 'notes.txt'), 'user notes');
      else {
        await rename(join(destination(project), 'SKILL.md'), join(root, 'old-skill'));
        await symlink(join(outside, 'SKILL.md'), join(destination(project), 'SKILL.md'));
      }
    }
    const result = await cli(['skill', 'upgrade']);
    expect(result.exitCode, attack).not.toBe(0);
    expect(result.envelope.ok).toBe(false); expect(result.stderr).not.toBe('');
    expect(await readFile(join(outside, 'SKILL.md'), 'utf8')).toBe('user data');
    if (attack === 'extra') expect(await readFile(join(destination(project), 'notes.txt'), 'utf8')).toBe('user notes');
    if (attack === 'unmanaged') expect(await readFile(join(destination(project), 'SKILL.md'), 'utf8')).toBe('user skill');
  }
});

it('serializes competing installs without leaving partial managed files', async () => {
  const { project, cli } = await fixture();
  const results = await Promise.all([cli(['skill', 'install']), cli(['skill', 'install'])]);
  expect(results.some(result => result.exitCode === 0)).toBe(true);
  for (const result of results) expect(result.envelope.ok || result.envelope.error.code === 'SKILL_BUSY').toBe(true);
  expect(await readFile(join(destination(project), 'SKILL.md'), 'utf8')).toContain('name: design');
  expect((await readdir(join(project, '.agents/skills'))).sort()).toEqual(completeEntries);
});

it('does not trust a forged ownership manifest listing arbitrary user files', async () => {
  const { project, cli } = await fixture();
  await mkdir(destination(project), { recursive: true });
  await writeFile(join(destination(project), 'notes.txt'), 'keep this');
  await writeFile(join(destination(project), '.designcanvas-managed.json'), JSON.stringify({ schemaVersion: 1, managedBy: 'designcanvas-cli', mode: 'installed', source: '', files: ['notes.txt'] }));
  expect((await cli(['skill', 'upgrade'])).exitCode).not.toBe(0);
  expect(await readFile(join(destination(project), 'notes.txt'), 'utf8')).toBe('keep this');
});

it('refuses dangling destination links and never follows their target during unlink', async () => {
  const { project, root, cli } = await fixture();
  await mkdir(join(project, '.agents/skills'), { recursive: true });
  await symlink(join(root, 'missing'), destination(project));
  expect((await cli(['skill', 'unlink'])).exitCode).not.toBe(0);
  expect((await lstat(destination(project))).isSymbolicLink()).toBe(true);
  await expect(lstat(join(root, 'missing'))).rejects.toMatchObject({ code: 'ENOENT' });
});

it('rolls back a publication failure including EXDEV without partial files or staging garbage', async () => {
  const { project, runtime, cli } = await fixture();
  await cli(['skill', 'install']);
  const original = await readFile(join(destination(project), 'SKILL.md'), 'utf8');
  for (const code of ['EIO', 'EXDEV']) {
    await expect(manageSkill(openProject(project, { runtimeRoot: runtime }), 'upgrade', { beforeCommit: async () => { throw Object.assign(new Error('publish failed'), { code }); } })).rejects.toMatchObject({ code });
    expect(await readFile(join(destination(project), 'SKILL.md'), 'utf8')).toBe(original);
    expect((await readdir(join(project, '.agents/skills'))).sort()).toEqual(completeEntries);
  }
});

it('recovers an interrupted complete-tree replacement on the next command', async () => {
  const { project, cli } = await fixture(); await cli(['skill', 'install']);
  const parent = join(project, '.agents/skills');
  await rename(destination(project), join(parent, '.designcanvas-backup'));
  await rename(join(parent, '.designcanvas-receipt'), join(parent, '.designcanvas-backup-receipt'));
  expect((await cli(['skill', 'install'])).exitCode).toBe(0);
  expect(await readFile(join(destination(project), 'SKILL.md'), 'utf8')).toContain('name: design');
  expect((await readdir(parent)).sort()).toEqual(completeEntries);
});

it('link upgrade and unlink preserve every workspace source file', async () => {
  const { project, cli } = await fixture();
  const source = resolve('skills/design/SKILL.md'); const original = await readFile(source, 'utf8');
  for (const action of ['upgrade', 'unlink']) {
    expect((await cli(['skill', 'link'], { schemaVersion: 1, targetProject: project })).exitCode).toBe(0);
    expect((await cli(['skill', action])).exitCode).toBe(0);
    expect((await lstat(join(destination(project), 'SKILL.md'))).isSymbolicLink()).toBe(false);
    expect(await readFile(source, 'utf8')).toBe(original);
  }
});

it.each(['stage-created', 'backup-partial', 'backup-empty', 'journal-published', 'stage-receipt-linked'])('recovers %s SIGKILL residue through every lifecycle entry', async mode => {
  for (const command of [['skill', 'install'], ['skill', 'upgrade'], ['skill', 'unlink'], ['init']]) {
    const { project, runtime, cli } = await fixture();
    expect((await cli(['skill', 'install'])).exitCode).toBe(0);
    expect(await crash(project, runtime, mode)).toBe('SIGKILL');
    const parent = join(project, '.agents/skills');
    if (mode === 'stage-created') expect(await readdir(join(parent, '.designcanvas-stage'))).toEqual([]);
    else if (mode.startsWith('backup')) {
      await expect(lstat(join(parent, '.designcanvas-backup/SKILL.md'))).rejects.toMatchObject({ code: 'ENOENT' });
      expect(await readFile(join(destination(project), 'SKILL.md'), 'utf8')).toContain('name: design');
      if (mode === 'backup-partial') expect(JSON.parse(await readFile(join(parent, '.designcanvas-backup-receipt'), 'utf8')).managedBy).toBe('designcanvas-cli');
      else await expect(lstat(join(parent, '.designcanvas-backup'))).rejects.toMatchObject({ code: 'ENOENT' });
    }
    const recovered = await cli(command);
    expect(recovered.exitCode, `${mode}: ${command.join(' ')}: ${recovered.stderr}`).toBe(0);
    expect(await readFile(join(destination(project), 'scripts/workflow.mjs'), 'utf8')).toContain('evaluate');
    expect((await readdir(parent)).sort()).toEqual(completeEntries);
  }
});

it('does not wedge fixed lifecycle paths if SIGKILL interrupts journal evidence publication', async () => {
  for (const command of [['skill', 'install'], ['skill', 'upgrade'], ['skill', 'unlink'], ['init']]) {
    const { project, runtime, cli } = await fixture(); await cli(['skill', 'install']);
    expect(await crash(project, runtime, 'journal-writing')).toBe('SIGKILL');
    const parent = join(project, '.agents/skills');
    const orphan = (await readdir(parent)).find(name => name.startsWith('.designcanvas-journal-') && name.endsWith('.tmp'))!;
    expect(orphan).toBeDefined();
    expect(await readFile(join(parent, orphan), 'utf8')).toBe('{partial');
    await expect(lstat(join(parent, '.designcanvas-journal'))).rejects.toMatchObject({ code: 'ENOENT' });
    const result = await cli(command); expect(result.exitCode, result.stderr).toBe(0);
    expect(await readFile(join(destination(project), 'SKILL.md'), 'utf8')).toContain('name: design');
    // A partial/unowned file is preserved; it is not a fixed-path lifecycle blocker.
    expect(await readFile(join(parent, orphan), 'utf8')).toBe('{partial');
    expect((await readdir(parent)).sort()).toEqual([orphan, ...completeEntries].sort());
  }
});

it('recovers prior-version empty stages and receipted partial backups without a journal', async () => {
  const { project, cli } = await fixture(); await cli(['skill', 'install']);
  const parent = join(project, '.agents/skills');
  await mkdir(join(parent, '.designcanvas-stage'));
  await cp(destination(project), join(parent, '.designcanvas-backup'), { recursive: true });
  await cp(join(parent, '.designcanvas-receipt'), join(parent, '.designcanvas-backup-receipt'));
  await unlink(join(parent, '.designcanvas-backup/SKILL.md'));
  expect((await cli(['init'])).exitCode).toBe(0);
  expect((await readdir(parent)).sort()).toEqual(completeEntries);
});

it('preserves unknown, corrupt, forged, and symlink residue rather than guessing ownership', async () => {
  for (const residue of ['unknown-stage', 'bad-stage', 'forged-stage', 'symlink-stage', 'unknown-backup', 'partial-backup-no-destination', 'bad-journal', 'symlink-journal']) {
    const { project, root, cli } = await fixture(); await cli(['skill', 'install']);
    const parent = join(project, '.agents/skills'); const stage = join(parent, '.designcanvas-stage'); const backup = join(parent, '.designcanvas-backup');
    let preserved: string;
    if (residue === 'bad-journal') { preserved = join(parent, '.designcanvas-journal'); await writeFile(preserved, '{partial'); }
    else if (residue === 'symlink-journal') { preserved = join(root, 'user.txt'); await writeFile(preserved, 'user content'); await symlink(preserved, join(parent, '.designcanvas-journal')); }
    else if (residue.includes('backup')) {
      await cp(destination(project), backup, { recursive: true });
      if (residue === 'unknown-backup') { preserved = join(backup, 'user.txt'); await writeFile(preserved, 'user content'); }
      else { await unlink(join(backup, 'SKILL.md')); await rename(destination(project), join(root, 'moved')); preserved = join(backup, 'bundle.json'); }
    } else if (residue === 'symlink-stage') { await symlink(destination(project), stage); preserved = join(destination(project), 'SKILL.md'); }
    else {
      await mkdir(stage);
      preserved = join(stage, residue === 'unknown-stage' ? 'user.txt' : '.designcanvas-managed.json');
      await writeFile(preserved, residue === 'forged-stage' ? JSON.stringify({ schemaVersion: 1, managedBy: 'designcanvas-cli', mode: 'installed', source: '', files: ['user.txt'] }) : 'user content');
    }
    const before = await readFile(preserved, 'utf8');
    expect((await cli(['skill', 'upgrade'])).exitCode, residue).not.toBe(0);
    expect(await readFile(preserved, 'utf8')).toBe(before);
  }
});

it('new explicit installs are complete verified portable bundles with ownership outside distribution bytes', async () => {
  const { project, cli } = await fixture(); expect((await cli(['skill', 'install'])).exitCode).toBe(0);
  const { verifySkill } = await import('../src/distribution/skill-bundle.js');
  expect((await verifySkill(destination(project))).releaseVersion).toBe('0.1.0');
  expect(await readFile(join(project, '.agents/skills/.designcanvas-receipt'), 'utf8')).toContain('bundleDigest');
});
it('preserves customized legacy four-file trees instead of treating their marker as content ownership', async () => {
  const { project, cli } = await fixture(); const dest = destination(project); await mkdir(join(dest, 'references'), { recursive: true }); await mkdir(join(dest, 'scripts'));
  const files = ['SKILL.md', 'references/brief-template.md', 'references/cli-contract.md', 'scripts/workflow.mjs'];
  for (const file of files) await writeFile(join(dest, file), 'user customization');
  await writeFile(join(dest, '.designcanvas-managed.json'), JSON.stringify({ schemaVersion: 1, managedBy: 'designcanvas-cli', mode: 'installed', source: '', files }));
  expect((await cli(['skill', 'upgrade'])).envelope).toMatchObject({ ok: false, error: { code: 'UNSAFE_SKILL_PATH' } });
  for (const file of files) expect(await readFile(join(dest, file), 'utf8')).toBe('user customization');
});
it('migrates exact historical four-file bytes and receipt into a complete owned tree', async () => {
  const { project, cli } = await fixture(); const dest = destination(project);
  const legacy = JSON.parse(await readFile(resolve('packages/cli/test/fixtures/legacy-skill.json'), 'utf8')) as Record<string, string>;
  for (const [file, bytes] of Object.entries(legacy)) { await mkdir(join(dest, file, '..'), { recursive: true }); await writeFile(join(dest, file), bytes); }
  await writeFile(join(dest, '.designcanvas-managed.json'), JSON.stringify({ schemaVersion: 1, managedBy: 'designcanvas-cli', mode: 'installed', source: '', files: Object.keys(legacy) }));
  expect((await cli(['skill', 'install'])).exitCode).toBe(0);
  const { verifySkill } = await import('../src/distribution/skill-bundle.js'); expect((await verifySkill(dest)).releaseVersion).toBe('0.1.0');
});
it('never claims or deletes an externally copied complete tree or its user extras', async () => {
  const f = await fixture(); expect((await f.cli(['skill', 'install'])).exitCode).toBe(0);
  await unlink(join(f.project, '.agents/skills/.designcanvas-receipt'));
  for (const action of ['install', 'upgrade', 'unlink']) expect((await f.cli(['skill', action])).envelope).toMatchObject({ ok: false, error: { code: 'UNSAFE_SKILL_PATH' } });
  const original = await readFile(join(destination(f.project), 'bundle.json'));
  await writeFile(join(destination(f.project), 'notes.txt'), 'keep user extras');
  expect((await f.cli(['skill', 'upgrade'])).exitCode).toBe(1);
  expect(await readFile(join(destination(f.project), 'bundle.json'))).toEqual(original); expect(await readFile(join(destination(f.project), 'notes.txt'), 'utf8')).toBe('keep user extras');
});
it('preserves torn unverified staged bytes after a killed copy and reports the ownership ambiguity', async () => {
  const { project, runtime, cli } = await fixture(); expect((await cli(['skill', 'install'])).exitCode).toBe(0);
  expect(await crash(project, runtime, 'stage-file-writing')).toBe('SIGKILL');
  const partial = join(project, '.agents/skills/.designcanvas-stage/SKILL.md'); expect(await readFile(partial, 'utf8')).toBe('{partial');
  expect((await cli(['skill', 'upgrade'])).envelope).toMatchObject({ ok: false, error: { code: 'UNSAFE_SKILL_PATH' } });
  expect(await readFile(partial, 'utf8')).toBe('{partial'); expect(await readFile(join(destination(project), 'SKILL.md'), 'utf8')).toContain('name: design');
  const retainedEntry = spawnSync(process.execPath, [join(destination(project), 'scripts/designcanvas.mjs'), 'prepare', '--project', project, '--json'], { encoding: 'utf8', env: { ...process.env, DESIGNCANVAS_RUNTIME_ROOT: runtime } });
  expect(retainedEntry.status, retainedEntry.stderr).toBe(0); expect(JSON.parse(retainedEntry.stdout).data.prepared).toBe(true);
});

function receiptFault(project: string, runtime: string, fault: string, words: string[], input: unknown = { schemaVersion: 1 }) {
  const result = spawnSync(process.execPath, ['--import', resolve('packages/cli/test/fixtures/skill-receipt-failure.mjs'), resolve('packages/cli/dist/bin.js'), ...words, '--project', project, '--json', '--input', '-'], { encoding: 'utf8', input: JSON.stringify(input), env: { ...process.env, DESIGNCANVAS_RUNTIME_ROOT: runtime, SKILL_TEST_RECEIPT_FAULT: fault } });
  return { ...result, envelope: JSON.parse(result.stdout) };
}
it.each(['corrupt', 'mismatch', 'symlink'])('preserves %s receipts beside empty stages before recovery deletes anything', async kind => {
  const f = await fixture(); expect((await f.cli(['skill', 'install'])).exitCode).toBe(0);
  const parent = join(f.project, '.agents/skills'); const stage = join(parent, '.designcanvas-stage'); const receipt = join(parent, '.designcanvas-stage-receipt');
  const journal = await readFile(join(parent, '.designcanvas-receipt')); await writeFile(join(parent, '.designcanvas-journal'), journal); await mkdir(stage);
  if (kind === 'corrupt') await writeFile(receipt, 'Unknown receipt bytes');
  else if (kind === 'mismatch') await writeFile(receipt, JSON.stringify({ schemaVersion: 1, managedBy: 'designcanvas-cli', mode: 'linked', source: f.root, files: ['SKILL.md', 'references/brief-template.md', 'references/cli-contract.md', 'scripts/workflow.mjs'] }));
  else { const outside = join(f.root, 'outside-receipt'); await writeFile(outside, journal); await symlink(outside, receipt); }
  const before = await readFile(receipt); const result = await f.cli(['skill', 'install']);
  expect(result.envelope).toMatchObject({ ok: false, error: { code: 'UNSAFE_SKILL_PATH' } });
  expect(await readFile(receipt)).toEqual(before); expect((await lstat(receipt)).isSymbolicLink()).toBe(kind === 'symlink');
  expect(await readdir(stage)).toEqual([]); expect(await readFile(join(parent, '.designcanvas-journal'))).toEqual(journal);
});
it.each(['corrupt', 'mismatch', 'symlink'])('preserves %s receipts when failed installation cleans an empty stage', async kind => {
  const f = await fixture(); const result = receiptFault(f.project, f.runtime, 'empty-stage-' + kind, ['skill', 'install']);
  expect(result.envelope).toMatchObject({ ok: false, error: { code: 'UNSAFE_SKILL_PATH' } });
  const parent = join(f.project, '.agents/skills'); const receipt = join(parent, '.designcanvas-stage-receipt');
  const journal = await readFile(join(parent, '.designcanvas-journal'), 'utf8');
  const expectedBytes = kind === 'corrupt' ? 'Unknown receipt bytes' : kind === 'symlink' ? journal : JSON.stringify({ schemaVersion: 1, managedBy: 'designcanvas-cli', mode: 'linked', source: '/synthetic-unrelated-source', files: ['SKILL.md', 'references/brief-template.md', 'references/cli-contract.md', 'scripts/workflow.mjs'] });
  expect(await readdir(join(parent, '.designcanvas-stage'))).toEqual([]); expect(await readFile(receipt, 'utf8')).toBe(expectedBytes);
  expect((await lstat(receipt)).isSymbolicLink()).toBe(kind === 'symlink'); expect(await readFile(join(parent, '.designcanvas-journal'), 'utf8')).toContain('bundleDigest');
});
it.each(['installed', 'linked'])('recovers the first %s tree when only sibling receipt publication fails', async mode => {
  const f = await fixture(); const words = mode === 'linked' ? ['skill', 'link'] : ['skill', 'install']; const input = mode === 'linked' ? { schemaVersion: 1, targetProject: f.project } : { schemaVersion: 1 };
  const failed = receiptFault(f.project, f.runtime, 'publication', words, input); expect(failed.status).toBe(1);
  const parent = join(f.project, '.agents/skills'); const stagedReceipt = await readFile(join(parent, '.designcanvas-stage-receipt'));
  expect(await readFile(join(parent, '.designcanvas-journal'))).toEqual(stagedReceipt);
  const before = await readFile(join(destination(f.project), 'SKILL.md'));
  const retried = await f.cli(words, input); expect(retried.exitCode, retried.stderr).toBe(0);
  expect(await readFile(join(destination(f.project), 'SKILL.md'))).toEqual(before);
  expect((await lstat(join(destination(f.project), 'SKILL.md'))).isSymbolicLink()).toBe(mode === 'linked');
  expect((await readdir(parent)).sort()).toEqual(completeEntries);
});

it.each(['designcanvas', '.designcanvas-receipt'])('preserves a foreign %s introduced at the install syscall and retains recovery evidence', async target => {
  const f = await fixture(); const parent = join(f.project, '.agents/skills'); const evidence = join(f.root, 'race.json');
  const result = spawnSync(process.execPath, ['--import', resolve('packages/cli/test/fixtures/skill-publication-race.mjs'), resolve('packages/cli/dist/bin.js'), 'skill', 'install', '--project', f.project, '--json'], { encoding: 'utf8', env: { ...process.env, DESIGNCANVAS_RUNTIME_ROOT: f.runtime, SKILL_RACE_PROJECT: f.project, SKILL_RACE_TARGET: target, SKILL_RACE_EVIDENCE: evidence } });
  const observed = JSON.parse(await readFile(evidence, 'utf8'));
  expect(result.status, result.stdout).toBe(1);
  expect(JSON.parse(result.stdout)).toMatchObject({ ok: false, error: { code: 'UNSAFE_SKILL_PATH' } });
  expect((await lstat(join(parent, target))).ino).toBe(observed.ino);
  if (target.endsWith('receipt')) expect(await readFile(join(parent, target), 'utf8')).toBe('foreign receipt bytes must be preserved');
  expect(await readFile(join(parent, '.designcanvas-journal'), 'utf8')).toContain('bundleDigest');
  expect((await f.cli(['skill', 'install'])).exitCode).toBe(1);
  expect(await readFile(join(parent, '.designcanvas-journal'), 'utf8')).toContain('bundleDigest');
  expect((await lstat(join(parent, target))).ino).toBe(observed.ino);
  // The fixture explicitly moves its own competing entry away; retry can recover.
  await rename(join(parent, target), join(f.root, 'foreign-preserved'));
  expect((await f.cli(['skill', 'install'])).exitCode).toBe(0);
  expect((await readdir(parent)).sort()).toEqual(completeEntries);
});

it.each(['designcanvas', '.designcanvas-receipt', '.designcanvas-backup', '.designcanvas-backup-receipt'])('preserves prior complete entries on upgrade races at %s and recovers after explicit conflict removal', async target => {
  const f = await fixture(); expect((await f.cli(['skill', 'install'])).exitCode).toBe(0);
  const parent = join(f.project, '.agents/skills'); const evidence = join(f.root, 'race.json');
  const original = await readFile(join(destination(f.project), 'bundle.json'));
  const result = spawnSync(process.execPath, ['--import', resolve('packages/cli/test/fixtures/skill-publication-race.mjs'), resolve('packages/cli/dist/bin.js'), 'skill', 'upgrade', '--project', f.project, '--json'], { encoding: 'utf8', env: { ...process.env, DESIGNCANVAS_RUNTIME_ROOT: f.runtime, SKILL_RACE_PROJECT: f.project, SKILL_RACE_TARGET: target, SKILL_RACE_EVIDENCE: evidence } });
  const observed = JSON.parse(await readFile(evidence, 'utf8')); expect(result.status, result.stdout).toBe(1);
  expect((await lstat(join(parent, target))).ino).toBe(observed.ino);
  const old = target === '.designcanvas-backup' ? destination(f.project) : join(parent, '.designcanvas-backup');
  expect(await readFile(join(old, 'bundle.json'))).toEqual(original);
  expect(await readFile(join(parent, '.designcanvas-journal'), 'utf8')).toContain('bundleDigest');
  expect((await f.cli(['skill', 'install'])).exitCode).toBe(1);
  expect(await readFile(join(parent, '.designcanvas-journal'), 'utf8')).toContain('bundleDigest');
  expect((await lstat(join(parent, target))).ino).toBe(observed.ino);
  await rename(join(parent, target), join(f.root, 'foreign-preserved'));
  expect((await f.cli(['skill', 'install'])).exitCode).toBe(0);
  expect(await readFile(join(destination(f.project), 'bundle.json'))).toEqual(original);
  expect((await readdir(parent)).sort()).toEqual(completeEntries);
});

it.each(['designcanvas', '.designcanvas-receipt'])('refuses no-clobber conflicts while recovering a prior backup at %s', async target => {
  const f = await fixture(); expect((await f.cli(['skill', 'install'])).exitCode).toBe(0);
  const parent = join(f.project, '.agents/skills'); const evidence = join(f.root, 'race.json');
  const original = await readFile(join(destination(f.project), 'bundle.json'));
  await rename(destination(f.project), join(parent, '.designcanvas-backup')); await rename(join(parent, '.designcanvas-receipt'), join(parent, '.designcanvas-backup-receipt'));
  const result = spawnSync(process.execPath, ['--import', resolve('packages/cli/test/fixtures/skill-publication-race.mjs'), resolve('packages/cli/dist/bin.js'), 'skill', 'install', '--project', f.project, '--json'], { encoding: 'utf8', env: { ...process.env, DESIGNCANVAS_RUNTIME_ROOT: f.runtime, SKILL_RACE_PROJECT: f.project, SKILL_RACE_TARGET: target, SKILL_RACE_EVIDENCE: evidence } });
  const observed = JSON.parse(await readFile(evidence, 'utf8')); expect(result.status, result.stdout).toBe(1);
  expect((await lstat(join(parent, target))).ino).toBe(observed.ino);
  expect(await readFile(join(target === 'designcanvas' ? join(parent, '.designcanvas-backup') : destination(f.project), 'bundle.json'))).toEqual(original);
  if (target.endsWith('receipt')) expect(await readFile(join(parent, target), 'utf8')).toBe('foreign receipt bytes must be preserved');
  await rename(join(parent, target), join(f.root, 'foreign-preserved'));
  expect((await f.cli(['skill', 'install'])).exitCode).toBe(0);
  expect(await readFile(join(destination(f.project), 'bundle.json'))).toEqual(original);
  expect((await readdir(parent)).sort()).toEqual(completeEntries);
});

it('accepts an existing trusted 0755 skills parent without changing its mode', async () => {
  const f = await fixture(); const parent = join(f.project, '.agents/skills'); await mkdir(parent, { recursive: true, mode: 0o755 });
  const before = (await lstat(parent)).mode;
  expect((await f.cli(['skill', 'install'])).exitCode).toBe(0); expect((await lstat(parent)).mode).toBe(before);
});

it('never replaces a competing journal at publication or on retry and keeps the installed entry complete', async () => {
  const f = await fixture(); expect((await f.cli(['skill', 'install'])).exitCode).toBe(0);
  const parent = join(f.project, '.agents/skills'); const evidence = join(f.root, 'race.json'); const target = '.designcanvas-journal';
  const before = await readFile(join(destination(f.project), 'bundle.json'));
  const result = spawnSync(process.execPath, ['--import', resolve('packages/cli/test/fixtures/skill-publication-race.mjs'), resolve('packages/cli/dist/bin.js'), 'skill', 'upgrade', '--project', f.project, '--json'], { encoding: 'utf8', env: { ...process.env, DESIGNCANVAS_RUNTIME_ROOT: f.runtime, SKILL_RACE_PROJECT: f.project, SKILL_RACE_TARGET: target, SKILL_RACE_EVIDENCE: evidence } });
  const observed = JSON.parse(await readFile(evidence, 'utf8'));
  expect(result.status).toBe(1); expect(JSON.parse(result.stdout)).toMatchObject({ error: { code: 'UNSAFE_SKILL_PATH' } });
  expect((await lstat(join(parent, target))).ino).toBe(observed.ino); expect(await readFile(join(parent, target), 'utf8')).toBe('foreign receipt bytes must be preserved');
  expect((await f.cli(['skill', 'install'])).exitCode).toBe(1); expect(await readFile(join(destination(f.project), 'bundle.json'))).toEqual(before);
  expect((await lstat(join(parent, target))).ino).toBe(observed.ino);
});


it('preserves an unknown replacement of its temporary journal source at the actual syscall', async () => {
  const f = await fixture(); const evidence = join(f.root, 'race.json');
  const result = spawnSync(process.execPath, ['--import', resolve('packages/cli/test/fixtures/skill-publication-race.mjs'), resolve('packages/cli/dist/bin.js'), 'skill', 'install', '--project', f.project, '--json'], { encoding: 'utf8', env: { ...process.env, DESIGNCANVAS_RUNTIME_ROOT: f.runtime, SKILL_RACE_PROJECT: f.project, SKILL_RACE_SOURCE: 'journal', SKILL_RACE_EVIDENCE: evidence } });
  const observed = JSON.parse(await readFile(evidence, 'utf8')); expect(result.status).toBe(1);
  const path = join(f.project, '.agents/skills', observed.target);
  expect((await lstat(path)).ino).toBe(observed.ino); expect(await readFile(path, 'utf8')).toBe('foreign receipt bytes must be preserved');
});
