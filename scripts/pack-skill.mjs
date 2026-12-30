import { spawnSync } from 'node:child_process';
import { mkdtemp, mkdir, readFile, writeFile, rm, cp, lstat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve, dirname, basename } from 'node:path';
import { fileURLToPath } from 'node:url';
import { auditRuntime } from './check-licenses.mjs';
import { skillZipBytes } from './skill-archive.mjs';
const sourceRoot = fileURLToPath(new URL('..', import.meta.url));
async function pack() {
  const args = process.argv.slice(2);
  if (args.length !== 4 || args[0] !== '--tarball' || args[2] !== '--destination') throw new Error('DISTRIBUTION_OPTIONS');
  const { assembleSkill, verifyRuntime, verifySkill, assertCleanSource, sha256, canonicalJSON, publishOwnedDirectory, requireDistribution: check } = await import('../dist/distribution/skill-bundle.mjs');
  const tarball = resolve(args[1]); const destination = resolve(args[3]);
  const temporary = await mkdtemp(join(tmpdir(), 'dc-frozen-skill-')); let staging; let owned;
  const run = (options) => { const result = spawnSync('tar', options, { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 }); check(result.status === 0, 'TARBALL'); return result.stdout.trim().split('\n'); };
  try {
    // Copy once; every inspection and extraction uses these exact frozen bytes.
    const input = await readFile(tarball); const frozen = join(temporary, 'runtime.tgz'); await writeFile(frozen, input);
    const names = run(['-tzf', frozen]); const listing = run(['-tvzf', frozen]);
    check(listing.every(line => line[0] === '-' || line[0] === 'd'), 'TARBALL_SPECIAL_FILE');
    check(new Set(names).size === names.length && names.every(name => name.startsWith('package/') && !/[\\\x00-\x1f]/.test(name) && name.replace(/\/$/, '').split('/').every(part => part && part !== '.' && part !== '..')), 'TARBALL_PATH');
    run(['-xzf', frozen, '-C', temporary]); const runtimeRoot = join(temporary, 'package');
    const identity = await verifyRuntime(runtimeRoot);
    if (identity.buildKind === 'release') assertCleanSource(sourceRoot, identity.sourceRevision);
    // Keep license closure and source notices independently audited, not merely self-hashed.
    const licenses = JSON.parse(await readFile(join(runtimeRoot, 'dist/licenses/runtime.json'), 'utf8'));
    check(canonicalJSON(licenses) === canonicalJSON(auditRuntime(sourceRoot)), 'LICENSE_CLOSURE');
    for (const notice of new Set(licenses.packages.flatMap(dependency => dependency.notices))) check(sha256(await readFile(join(runtimeRoot, 'dist/licenses', notice))) === sha256(await readFile(join(sourceRoot, notice))), 'LICENSE_NOTICE_CHANGED');
    const parent = dirname(destination); const parentStat = await lstat(parent);
    check(parentStat.isDirectory() && !parentStat.isSymbolicLink() && parentStat.uid === process.getuid?.() && (parentStat.mode & 0o077) === 0, 'PRIVATE_OUTPUT_PARENT_REQUIRED');
    check(!(await lstat(destination).catch(error => { if (error.code === 'ENOENT') return null; throw error; })), 'DESTINATION_EXISTS');
    staging = await mkdtemp(join(parent, '.designcanvas-pack-')); owned = await lstat(staging);
    const directory = join(staging, 'designcanvas'); const manifest = await assembleSkill({ runtimeRoot, templateRoot: join(runtimeRoot, 'dist/managed'), destination: directory, identity: { sourceRevision: identity.sourceRevision, buildKind: identity.buildKind } });
    const zip = await skillZipBytes(directory, manifest);
    await writeFile(join(staging, `designcanvas-${manifest.releaseVersion}.zip`), zip, { flag: 'wx' });
    const installer = join(staging, 'distribution', manifest.releaseVersion, 'designcanvas');
    await mkdir(dirname(installer), { recursive: true });
    await cp(directory, installer, { recursive: true, errorOnExist: true });
    check(canonicalJSON(await verifySkill(installer)) === canonicalJSON(manifest), 'INSTALLER_TREE');
    const report = { ok: true, formatVersion: 1, releaseVersion: manifest.releaseVersion, sourceRevision: manifest.sourceRevision, buildKind: manifest.buildKind, bundleDigest: manifest.bundleDigest, runtimeDigest: manifest.runtimeDigest, tarballSha256: sha256(input), zipSha256: sha256(zip), sourceFallback: false };
    await writeFile(join(staging, 'distribution.json'), canonicalJSON(report) + '\n');
    await publishOwnedDirectory(dirname(destination), basename(staging), basename(destination), `${owned.dev}:${owned.ino}`);
    return report;
  } finally {
    if (staging && owned) {
      const current = await lstat(staging).catch(error => { if (error.code === 'ENOENT') return null; throw error; });
      if (current?.dev === owned.dev && current.ino === owned.ino && !current.isSymbolicLink()) await rm(staging, { recursive: true });
    }
    await rm(temporary, { recursive: true, force: true });
  }
}
try { process.stdout.write(JSON.stringify(await pack()) + '\n'); }
catch (error) { process.stdout.write(JSON.stringify({ ok: false, error: { code: error.code?.startsWith('DISTRIBUTION_') ? error.code : error.message === 'DISTRIBUTION_OPTIONS' ? error.message : 'DISTRIBUTION_ASSEMBLY_FAILED', message: error.code === 'DISTRIBUTION_PRIVATE_OUTPUT_PARENT_REQUIRED' ? 'Create a private output parent with mktemp -d or mkdir -m 700; existing directories are never changed' : error.message } }) + '\n'); process.exitCode = 1; }
