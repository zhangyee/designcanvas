import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { lstat, mkdtemp, readFile, realpath, rm } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { tmpdir } from 'node:os';
import { ensureProject, isFsError, openProject, type ProjectContext } from '@designcanvas/core';
import { getRuntime } from '../../server/src/runtime.js';
import { assembleSkill, verifyRuntime, verifySkill } from './distribution/skill-bundle.js';
import { canonicalJSON, executionPath, requireDistribution as check, requiredTemplates, runtimeDigest, sha256, templatePaths, validateManifest, type DistributionFile, type DistributionManifestV1 } from './distribution/manifest.js';
import { cacheRuntime, distributionFailure, durableFile, regularRead, sealedRead } from './distribution/runtime-cache.js';
import { assertExecutionIdentity } from './distribution/runtime-identity.js';
export interface PrepareRuntimeOptions {
  skillRoot: string; projectRoot: string; mode: 'source' | 'installed';
  /** Parsed CLI command hint. Only exact diagnostics skip project preparation. */
  command?: string;
  /** Explicit function seams for isolated filesystem/process tests; never environment hooks. */
  cacheRoot?: string; runtimeStateRoot?: string; afterCopy?: (path: string) => Promise<void>;
}
async function sourceSnapshot(skillRoot: string, staging: string): Promise<string> {
  const ownRoot = fileURLToPath(new URL(/* @vite-ignore */ '../../../', import.meta.url));
  check(await realpath(skillRoot) === await realpath(ownRoot), 'SOURCE_REQUIRED');
  const workspace = JSON.parse(await readFile(join(ownRoot, 'package.json'), 'utf8'));
  const gitMarker = await lstat(join(ownRoot, '.git'));
  check(workspace.name === 'designcanvas' && workspace.private === true && Array.isArray(workspace.workspaces) && (gitMarker.isFile() || gitMarker.isDirectory()), 'SOURCE_REQUIRED');
  let checkout: string;
  try { checkout = (await promisify(execFile)('git', ['rev-parse', '--show-toplevel'], { cwd: ownRoot, timeout: 2_000 })).stdout.trim(); } catch { check(false, 'SOURCE_REQUIRED'); }
  check(await realpath(checkout!) === await realpath(ownRoot), 'SOURCE_REQUIRED');
  const metadata = await regularRead(ownRoot, 'packages/cli/dist/runtime-identity.json');
  const identity = validateManifest(JSON.parse(metadata.toString()), 'runtime'); check(metadata.toString() === canonicalJSON(identity) + '\n', 'MANIFEST_ENCODING');
  const frozen = join(staging, 'package');
  for (const entry of [...identity.files, { path: 'dist/runtime-identity.json', size: metadata.length, sha256: sha256(metadata) }]) await durableFile(join(frozen, entry.path), await sealedRead(ownRoot, { ...entry, path: 'packages/cli/' + entry.path }));
  await verifyRuntime(frozen);
  // Only after every sealed prebuilt byte has passed verification may current
  // source instructions replace managed templates in our private snapshot.
  // Execution bytes and their identity never come from current unbuilt source.
  const templates = new Map<string, Buffer>();
  for (const path of templatePaths) {
    try { templates.set(path, await regularRead(ownRoot, 'packages/skill/managed/' + path)); }
    catch (error) { if (!requiredTemplates.includes(path) && isFsError(error, 'ENOENT')) continue; throw error; }
  }
  await rm(join(frozen, 'dist/managed'), { recursive: true });
  const files: DistributionFile[] = identity.files.filter(entry => !entry.path.startsWith('dist/managed/'));
  for (const [path, bytes] of templates) {
    const relative = 'dist/managed/' + path; await durableFile(join(frozen, relative), bytes);
    files.push({ path: relative, size: bytes.length, sha256: sha256(bytes) });
  }
  files.sort((a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0);
  check(canonicalJSON(files.filter(entry => executionPath(entry.path))) === canonicalJSON(identity.files.filter(entry => executionPath(entry.path))) && runtimeDigest(files) === identity.runtimeDigest, 'RUNTIME_DIGEST');
  const refreshed = { ...identity, buildKind: 'development' as const, files };
  await rm(join(frozen, 'dist/runtime-identity.json'));
  await durableFile(join(frozen, 'dist/runtime-identity.json'), Buffer.from(canonicalJSON(refreshed) + '\n'));
  await verifyRuntime(frozen);
  const destination = join(staging, 'skill');
  await assembleSkill({ runtimeRoot: frozen, templateRoot: join(frozen, 'dist/managed'), destination, identity: { sourceRevision: refreshed.sourceRevision, buildKind: refreshed.buildKind } }); return destination;
}
/** Cache-only materialization for explicit installs; never prepares a target project. */
export async function materializeLocalSkill(): Promise<{ root: string; manifest: DistributionManifestV1 }> {
  const ownPackage = fileURLToPath(new URL(/* @vite-ignore */ '../', import.meta.url));
  const ownRoot = resolve(ownPackage, '../..');
  let temporary: string | undefined;
  try {
    temporary = await mkdtemp(join(tmpdir(), 'designcanvas-install-'));
    let source: string;
    let workspace: { name?: string; private?: boolean } | undefined;
    if (resolve(ownPackage) === join(ownRoot, 'packages/cli')) {
      try { workspace = JSON.parse(await readFile(join(ownRoot, 'package.json'), 'utf8')); } catch (error) { if (!isFsError(error, 'ENOENT')) throw error; }
    }
    if (resolve(ownPackage) === join(ownRoot, 'packages/cli') && workspace?.name === 'designcanvas' && workspace.private === true) source = await sourceSnapshot(ownRoot, temporary);
    else {
      const identity = await verifyRuntime(ownPackage);
      source = join(temporary, 'skill');
      await assembleSkill({ runtimeRoot: ownPackage, templateRoot: join(ownPackage, 'dist/managed'), destination: source, identity: { sourceRevision: identity.sourceRevision, buildKind: identity.buildKind } });
    }
    const manifest = await verifySkill(source);
    return { root: await cacheRuntime(source, manifest), manifest };
  } catch (error) { return distributionFailure(error); }
  finally { if (temporary) await rm(temporary, { recursive: true, force: true }); }
}
export async function prepareRuntime(options: PrepareRuntimeOptions): Promise<{ bin: string; manifest: DistributionManifestV1; project: ProjectContext }> {
  let temporary: string | undefined;
  try {
    check(options.mode === 'source' || options.mode === 'installed', 'MODE');
    let source = resolve(options.skillRoot);
    if (options.mode === 'source') { temporary = await mkdtemp(join(tmpdir(), 'designcanvas-source-')); source = await sourceSnapshot(source, temporary); }
    const manifest = await verifySkill(source);
    check(manifest.files.some(file => file.path === 'runtime/cli/dist/bootstrap.mjs') && manifest.files.some(file => file.path === 'runtime/cli/dist/bootstrap-runtime-modules.json'), 'BOOTSTRAP_REQUIRED');
    const cached = await cacheRuntime(source, manifest, options.cacheRoot, { ...(options.afterCopy ? { afterCopy: options.afterCopy } : {}) });
    const projectOptions = options.runtimeStateRoot ? { runtimeRoot: options.runtimeStateRoot } : {};
    const project = openProject(options.projectRoot, projectOptions);
    if (options.command && ['status', 'doctor', 'stop'].includes(options.command)) return { bin: join(cached, 'runtime/cli/dist/bin.js'), manifest, project };
    const live = await getRuntime(project);
    if (live) assertExecutionIdentity(live, { ...manifest, commandProtocolVersion: 1 });
    return { bin: join(cached, 'runtime/cli/dist/bin.js'), manifest, project: await ensureProject(project.root, projectOptions) };
  } catch (error) { return distributionFailure(error); }
  finally { if (temporary) await rm(temporary, { recursive: true, force: true }); }
}
