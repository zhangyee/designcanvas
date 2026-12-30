import { mkdtemp, mkdir, writeFile, readFile, rm, cp, symlink } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { afterEach, expect, it } from 'vitest';

// Missing serialization/assembly must fail as behavior, before these modules exist.
const api = async () => {
  const module = await import('../src/distribution/skill-bundle.js').catch(() => ({}));
  expect(module, 'portable Skill assembly API is required').toHaveProperty('assembleSkill');
  return module as typeof import('../src/distribution/skill-bundle.js');
};
const roots: string[] = [];
afterEach(async () => { for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true }); });
const identity = { sourceRevision: 'a'.repeat(40), buildKind: 'development' as const };
async function fixture() {
  const root = await mkdtemp(join(tmpdir(), 'dc-skill-bundle-')); roots.push(root);
  const runtimeRoot = join(root, 'runtime'); const templateRoot = join(runtimeRoot, 'dist/managed');
  const files: Record<string, string> = {
    'package.json': JSON.stringify({ name: 'designcanvas-cli', version: '0.1.0', type: 'module', license: 'GPL-3.0-only' }),
    'dist/bootstrap.mjs': 'export const fixture = true;',
    'dist/bootstrap-runtime-modules.json': '{"schemaVersion":1,"packageLocations":[]}',
    'LICENSE': 'GPL fixture', 'README.md': 'fixture readme', 'dist/bin.js': 'console.log("fixture")',
    'dist/designcanvas-webkit-capture': 'sealed WebKit executable fixture',
    'dist/runtime-modules.json': '{"schemaVersion":1,"packageLocations":[]}',
    'dist/studio/index.html': '<script src="/studio-assets/assets/index.js"></script>',
    'dist/studio/assets/index.js': 'console.log("studio")',
    'dist/studio/runtime-modules.json': '{"schemaVersion":1,"packageLocations":[]}',
    'dist/licenses/runtime.json': '{"schemaVersion":1,"ok":true,"packages":[]}',
    'dist/licenses/THIRD_PARTY_NOTICES': 'notice',
    'dist/managed/SKILL.md': '---\nname: design\n---\nFixture instruction',
    'dist/managed/references/first-use.md': 'first use',
    'dist/managed/references/brief-template.md': 'brief', 'dist/managed/references/cli-contract.md': 'contract',
    'dist/managed/scripts/designcanvas.mjs': 'console.log("synthetic wrapper")',
    'dist/managed/scripts/workflow.mjs': 'export const fixture = true;',
  };
  for (const [path, content] of Object.entries(files)) { await mkdir(join(runtimeRoot, path, '..'), { recursive: true }); await writeFile(join(runtimeRoot, path), content); }
  return { root, runtimeRoot, templateRoot, destination: join(root, 'designcanvas'), identity: { ...identity } };
}
it('assembles reproducible complete movable trees from exactly the frozen runtime bytes', async () => {
  const { assembleSkill, sealRuntime, verifySkill } = await api(); const args = await fixture();
  await sealRuntime(args); const first = await assembleSkill(args);
  expect(first).toMatchObject({ formatVersion: 1, releaseVersion: '0.1.0', ...identity });
  expect(first.files.map(file => file.path)).toEqual(expect.arrayContaining(['SKILL.md', 'scripts/workflow.mjs', 'LICENSE', 'runtime/cli/dist/bin.js', 'runtime/cli/dist/studio/index.html', 'runtime/cli/dist/licenses/THIRD_PARTY_NOTICES']));
  expect(first.files.map(file => file.path)).not.toContain('bundle.json');
  expect(first).toEqual(await assembleSkill({ ...args, destination: join(args.root, 'second') }));
  await cp(args.destination, join(args.root, '中文 moved skill'), { recursive: true });
  await rm(args.runtimeRoot, { recursive: true });
  expect(await verifySkill(join(args.root, '中文 moved skill'))).toEqual(first);
  expect(await readFile(join(args.destination, 'runtime/cli/dist/bin.js'), 'utf8')).toBe('console.log("fixture")');
});
it('instruction and source identity changes alter full identity but preserve executable identity', async () => {
  const { assembleSkill, sealRuntime } = await api(); const args = await fixture(); await sealRuntime(args);
  const first = await assembleSkill(args);
  await writeFile(join(args.templateRoot, 'SKILL.md'), 'new instruction');
  const next = { ...args, identity: { ...identity, sourceRevision: 'b'.repeat(40) }, destination: join(args.root, 'new') };
  await sealRuntime(next); const second = await assembleSkill(next);
  expect(second.runtimeDigest).toBe(first.runtimeDigest); expect(second.bundleDigest).not.toBe(first.bundleDigest);
  await writeFile(join(args.runtimeRoot, 'dist/studio/assets/index.js'), 'changed execution'); await sealRuntime(next);
  const third = await assembleSkill({ ...next, destination: join(args.root, 'third') });
  expect(third.runtimeDigest).not.toBe(first.runtimeDigest);
});
it.each(['missing', 'damaged', 'extra', 'symlink', 'directory-link', 'traversal', 'metadata', 'unknown-key'] as const)('rejects %s complete artifacts without source fallback', async kind => {
  const { assembleSkill, sealRuntime, verifySkill, canonicalJSON } = await api(); const args = await fixture(); await sealRuntime(args); await assembleSkill(args);
  const target = join(args.destination, 'runtime/cli/dist/bin.js');
  if (kind === 'missing') await rm(join(args.destination, 'runtime/cli/dist/studio/index.html'));
  if (kind === 'damaged') await writeFile(target, 'damaged');
  if (kind === 'extra') await writeFile(join(args.destination, 'scripts/extra.mjs'), 'execute');
  if (kind === 'symlink') { await rm(target); await symlink(join(args.runtimeRoot, 'dist/bin.js'), target); }
  if (kind === 'directory-link') { await rm(join(args.destination, 'runtime'), { recursive: true }); await symlink(args.runtimeRoot, join(args.destination, 'runtime')); }
  if (['traversal', 'metadata', 'unknown-key'].includes(kind)) {
    const path = join(args.destination, 'bundle.json'); const value = JSON.parse(await readFile(path, 'utf8'));
    if (kind === 'traversal') value.files[0].path = '../outside';
    if (kind === 'metadata') value.runtimeDigest = '0'.repeat(64);
    if (kind === 'unknown-key') value.runtimeExclusions = ['dist/bin.js'];
    await writeFile(path, canonicalJSON(value) + '\n');
  }
  await expect(verifySkill(args.destination)).rejects.toMatchObject({ code: expect.stringMatching(/^DISTRIBUTION_/) });
});
it.each(['changed-runtime', 'changed-template', 'extra-runtime', 'native', 'symlink', 'source-mismatch', 'release-lie'] as const)('rejects unsafe or unpinned assembly: %s', async kind => {
  const { assembleSkill, sealRuntime } = await api(); const args = await fixture(); await sealRuntime(args);
  if (kind === 'changed-runtime') await writeFile(join(args.runtimeRoot, 'dist/bin.js'), 'changed');
  if (kind === 'changed-template') { args.templateRoot = join(args.root, 'templates'); await cp(join(args.runtimeRoot, 'dist/managed'), args.templateRoot, { recursive: true }); await writeFile(join(args.templateRoot, 'SKILL.md'), 'changed'); }
  if (kind === 'extra-runtime') await writeFile(join(args.runtimeRoot, 'dist/unknown.js'), 'unknown');
  if (kind === 'native') { await mkdir(join(args.runtimeRoot, 'dist/native')); await writeFile(join(args.runtimeRoot, 'dist/native/helper'), 'binary'); }
  if (kind === 'symlink') { await rm(join(args.runtimeRoot, 'dist/bin.js')); await symlink('/etc/hosts', join(args.runtimeRoot, 'dist/bin.js')); }
  if (kind === 'source-mismatch') args.identity = { ...identity, sourceRevision: 'b'.repeat(40) };
  if (kind === 'release-lie') (args.identity as { buildKind: string }).buildKind = 'release';
  await expect(assembleSkill(args)).rejects.toMatchObject({ code: expect.stringMatching(/^DISTRIBUTION_/) });
});
it('rejects release sealing without a clean source audit', async () => {
  const { sealRuntime } = await api(); const args = await fixture();
  await expect(sealRuntime({ ...args, identity: { ...identity, buildKind: 'release' } })).rejects.toMatchObject({ code: 'DISTRIBUTION_SOURCE_REQUIRED' });
});
it('pins fixed canonical hash domains independently of file metadata key order', async () => {
  const { canonicalJSON, runtimeDigest, bundleDigest } = await api();
  expect(canonicalJSON({ z: 1, a: { c: 2, b: [3, 'ü'] } })).toBe('{"a":{"b":[3,"ü"],"c":2},"z":1}');
  const files = [{ path: 'dist/bin.js', size: 0, sha256: 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855' }];
  const expected = createHash('sha256').update('designcanvas-runtime-v1\n[{"path":"dist/bin.js","sha256":"e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855","size":0}]').digest('hex');
  expect(runtimeDigest(files)).toBe(expected);
  expect(runtimeDigest([...files, { path: 'dist/managed/SKILL.md', size: 1, sha256: '0'.repeat(64) }, { path: 'dist/runtime-identity.json', size: 1, sha256: '0'.repeat(64) }])).toBe(expected);
  expect(bundleDigest(identity, expected, files)).not.toBe(bundleDigest({ ...identity, sourceRevision: 'c'.repeat(40) }, expected, files));
});

it('rejects a source revision with the right printed value but the wrong JSON type', async () => {
  const { sealRuntime } = await api(); const args = await fixture();
  await expect(sealRuntime({ ...args, identity: { ...identity, sourceRevision: [identity.sourceRevision] as unknown as string } })).rejects.toMatchObject({ code: 'DISTRIBUTION_IDENTITY' });
});
it('rejects noncanonical identity metadata, including duplicate JSON properties', async () => {
  const { sealRuntime, assembleSkill, verifySkill } = await api(); const args = await fixture(); await sealRuntime(args); await assembleSkill(args);
  const path = join(args.destination, 'bundle.json'); const original = await readFile(path, 'utf8');
  await writeFile(path, original.replace('{', '{"formatVersion":99,'));
  await expect(verifySkill(args.destination)).rejects.toMatchObject({ code: 'DISTRIBUTION_MANIFEST_ENCODING' });
});
it('seals a release only at the clean audited source revision and refuses dirty or mismatched source', async () => {
  const { sealRuntime } = await api(); const args = await fixture(); const sourceRoot = join(args.root, 'source'); await mkdir(sourceRoot);
  const git = (...words: string[]) => execFileSync('git', words, { cwd: sourceRoot, encoding: 'utf8' }).trim();
  git('init', '-q'); await writeFile(join(sourceRoot, 'source.txt'), 'fixture source'); git('add', 'source.txt');
  git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', '-c', 'commit.gpgsign=false', 'commit', '-qm', 'fixture');
  const release = { ...args, sourceRoot, identity: { buildKind: 'release' as const, sourceRevision: git('rev-parse', 'HEAD') } };
  expect(await sealRuntime(release)).toMatchObject(release.identity);
  await expect(sealRuntime({ ...release, identity: { ...release.identity, sourceRevision: '0'.repeat(40) } })).rejects.toMatchObject({ code: 'DISTRIBUTION_SOURCE_REVISION' });
  await writeFile(join(sourceRoot, 'source.txt'), 'uncommitted change');
  await expect(sealRuntime(release)).rejects.toMatchObject({ code: 'DISTRIBUTION_SOURCE_DIRTY' });
});
it('keeps source-only documentation outside execution identity and includes the separate bootstrap helper', async () => {
  const { sealRuntime } = await api(); const args = await fixture(); const first = await sealRuntime(args);
  await writeFile(join(args.runtimeRoot, 'README.md'), 'new source documentation');
  expect((await sealRuntime(args)).runtimeDigest).toBe(first.runtimeDigest);
  await writeFile(join(args.runtimeRoot, 'dist/bootstrap.mjs'), 'export const helper = 1;');
  await writeFile(join(args.runtimeRoot, 'dist/bootstrap-runtime-modules.json'), '{"schemaVersion":1,"packageLocations":[]}');
  const helper = await sealRuntime(args); expect(helper.runtimeDigest).not.toBe(first.runtimeDigest);
  await writeFile(join(args.runtimeRoot, 'dist/bootstrap.mjs'), 'export const helper = 2;');
  expect((await sealRuntime(args)).runtimeDigest).not.toBe(helper.runtimeDigest);
});
it('rejects missing Studio assets even when no old manifest is available', async () => {
  const { sealRuntime } = await api(); const args = await fixture(); await rm(join(args.runtimeRoot, 'dist/studio/assets/index.js'));
  await expect(sealRuntime(args)).rejects.toMatchObject({ code: 'DISTRIBUTION_STUDIO_ASSETS' });
});
it('requires independent contributor evidence for the optional bootstrap and audits its actual closure', async () => {
  const { sealRuntime } = await api(); const args = await fixture(); await writeFile(join(args.runtimeRoot, 'dist/bootstrap.mjs'), 'export {};'); await rm(join(args.runtimeRoot, 'dist/bootstrap-runtime-modules.json'));
  await expect(sealRuntime(args)).rejects.toMatchObject({ code: 'DISTRIBUTION_BOOTSTRAP_INVENTORY' });
  await writeFile(join(args.runtimeRoot, 'dist/bootstrap-runtime-modules.json'), '{"schemaVersion":1,"packageLocations":["node_modules/unlicensed"]}');
  await expect(sealRuntime(args)).rejects.toMatchObject({ code: 'DISTRIBUTION_LICENSE_INVENTORY' });
});
it('rejects coercible digest values at the exported strict manifest boundary', async () => {
  const { sealRuntime, validateManifest } = await api(); const args = await fixture(); const manifest = await sealRuntime(args);
  expect(() => validateManifest({ ...manifest, runtimeDigest: [manifest.runtimeDigest] }, 'runtime')).toThrowError(expect.objectContaining({ code: 'DISTRIBUTION_MANIFEST_VERSION' }));
});

it('requires the portable entry in every sealed complete runtime', async () => {
  const { sealRuntime } = await api(); const args = await fixture();
  await rm(join(args.templateRoot, 'scripts/designcanvas.mjs'));
  await expect(sealRuntime(args)).rejects.toMatchObject({ code: 'DISTRIBUTION_RUNTIME_LAYOUT' });
});
it('requires the standalone first-use instructions in a complete runtime payload', async () => {
  const { sealRuntime } = await api(); const args = await fixture(); await rm(join(args.templateRoot, 'references/first-use.md'));
  await expect(sealRuntime(args)).rejects.toMatchObject({ code: 'DISTRIBUTION_RUNTIME_LAYOUT' });
});
