import { lstat, readdir, readFile, mkdir, writeFile, rename, rm } from 'node:fs/promises';
import { dirname, join, resolve, relative, isAbsolute } from 'node:path';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { bundleDigest, canonicalJSON, DistributionError, executableSkillPath, type DistributionFile, type DistributionIdentity, type DistributionManifestV1, type DistributionVersion, type RuntimeIdentityV1, releaseVersion, requireDistribution as check, requiredRuntime, requiredTemplates, runtimeDigest, runtimeIdentityPath, runtimePath, safePath, sha256, skillPath, templatePath, validateIdentity, validateManifest, webkitCapturePath } from './manifest.js';
export * from './manifest.js';
type Files = Map<string, Buffer>;
async function regularTree(root: string): Promise<Files> {
  const files: Files = new Map();
  const visit = async (path: string) => {
    const stat = await lstat(join(root, path)); check(!stat.isSymbolicLink(), 'SYMLINK');
    if (stat.isDirectory()) { for (const name of (await readdir(join(root, path))).sort()) { const child = path ? path + '/' + name : name; check(safePath(child), 'UNSAFE_PATH'); await visit(child); } }
    else { check(stat.isFile() && stat.nlink === 1, 'SPECIAL_FILE'); files.set(path, await readFile(join(root, path))); }
  };
  await visit(''); return files;
}
function entries(files: Files): DistributionFile[] { return [...files].sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0).map(([path, bytes]) => ({ path, size: bytes.length, sha256: sha256(bytes) })); }
function json(bytes: Buffer | undefined): unknown { check(bytes, 'MISSING_FILE'); try { return JSON.parse(bytes.toString('utf8')); } catch { throw new DistributionError('DISTRIBUTION_INVALID_JSON'); } }
function manifestJSON(bytes: Buffer | undefined): unknown { const value = json(bytes); check(bytes!.toString('utf8') === canonicalJSON(value) + '\n', 'MANIFEST_ENCODING'); return value; }
function same(a: unknown, b: unknown, code: string): void { check(canonicalJSON(a) === canonicalJSON(b), code); }
function validateRuntimeFiles(files: Files, version: DistributionVersion, allowPreWebKitRuntime = false): void {
  check(files.has('dist/bootstrap.mjs') === files.has('dist/bootstrap-runtime-modules.json'), 'BOOTSTRAP_INVENTORY');
  check(files.has('dist/bootstrap.mjs'), 'BOOTSTRAP_REQUIRED');
  check([...files.keys()].every(runtimePath) && requiredRuntime.every(path => files.has(path) || allowPreWebKitRuntime && path === webkitCapturePath), 'RUNTIME_LAYOUT');
  const metadata = json(files.get('package.json')) as Record<string, unknown>;
  check(metadata.name === 'designcanvas-cli' && metadata.version === version && metadata.type === 'module' && metadata.license === 'GPL-3.0-only' && !metadata.private && Object.keys({ ...(metadata.dependencies as object), ...(metadata.optionalDependencies as object), ...(metadata.peerDependencies as object) }).length === 0, 'PACKAGE');
  const licenses = json(files.get('dist/licenses/runtime.json')) as { schemaVersion: number; ok: boolean; packages: { location: string; notices: string[] }[] };
  check(licenses.schemaVersion === 1 && licenses.ok && Array.isArray(licenses.packages), 'LICENSES');
  for (const dependency of licenses.packages) { check(typeof dependency.location === 'string' && Array.isArray(dependency.notices), 'LICENSES'); for (const notice of dependency.notices) check(safePath(notice) && files.has('dist/licenses/' + notice), 'LICENSE_NOTICE'); }
  check(files.has('dist/bootstrap.mjs') === files.has('dist/bootstrap-runtime-modules.json'), 'BOOTSTRAP_INVENTORY');
  for (const path of ['dist/runtime-modules.json', 'dist/studio/runtime-modules.json', ...(files.has('dist/bootstrap.mjs') ? ['dist/bootstrap-runtime-modules.json'] : [])]) {
    const inventory = json(files.get(path)) as { schemaVersion: number; packageLocations: string[] };
    check(inventory.schemaVersion === 1 && Array.isArray(inventory.packageLocations) && inventory.packageLocations.every(location => licenses.packages.some(dependency => dependency.location === location)), 'LICENSE_INVENTORY');
  }
  const html = files.get('dist/studio/index.html')!.toString('utf8');
  const assets = [...html.matchAll(/(?:src|href)=["']\/studio-assets\/(assets\/[A-Za-z0-9_.-]+)["']/g)].map(match => 'dist/studio/' + match[1]);
  check(assets.length > 0 && assets.every(path => files.has(path)), 'STUDIO_ASSETS');
}
function verifyFrozen<Version extends DistributionVersion>(files: Files, version: Version, allowPreWebKitRuntime = false): RuntimeIdentityV1<Version> {
  validateRuntimeFiles(files, version, allowPreWebKitRuntime); const identity = validateManifest(manifestJSON(files.get(runtimeIdentityPath)), 'runtime', version);
  const payload = new Map(files); payload.delete(runtimeIdentityPath);
  same(entries(payload), identity.files, 'FROZEN_BYTES_CHANGED'); check(runtimeDigest(identity.files) === identity.runtimeDigest, 'RUNTIME_DIGEST');
  return identity;
}
async function typed<T>(action: () => Promise<T>): Promise<T> {
  try { return await action(); } catch (error) { if (error instanceof DistributionError) throw error; throw new DistributionError('DISTRIBUTION_IO', error instanceof Error ? error.message : 'Distribution input unavailable'); }
}
export function assertCleanSource(sourceRoot: string, sourceRevision: string): void {
  try {
    check(execFileSync('git', ['rev-parse', 'HEAD'], { cwd: sourceRoot, encoding: 'utf8' }).trim() === sourceRevision, 'SOURCE_REVISION');
    check(execFileSync('git', ['status', '--porcelain', '--untracked-files=all'], { cwd: sourceRoot, encoding: 'utf8' }).trim() === '', 'SOURCE_DIRTY');
  } catch (error) { if (error instanceof DistributionError) throw error; throw new DistributionError('DISTRIBUTION_SOURCE_AUDIT'); }
}
/** Build-only sealing. It records every packaged byte; assembly never reseals or rebuilds. */
export async function sealRuntime(options: { runtimeRoot: string; identity: DistributionIdentity; sourceRoot?: string }): Promise<RuntimeIdentityV1> {
  return typed(async () => {
    validateIdentity(options.identity);
    if (options.identity.buildKind === 'release') { check(options.sourceRoot, 'SOURCE_REQUIRED'); assertCleanSource(options.sourceRoot, options.identity.sourceRevision); }
    // A build checkout contains source files: only the fixed package roots are selected here.
    const files = new Map<string, Buffer>();
    for (const path of ['package.json', 'LICENSE', 'README.md']) { const stat = await lstat(join(options.runtimeRoot, path)); check(stat.isFile() && !stat.isSymbolicLink(), 'SPECIAL_FILE'); files.set(path, await readFile(join(options.runtimeRoot, path))); }
    for (const [path, bytes] of await regularTree(join(options.runtimeRoot, 'dist'))) files.set('dist/' + path, bytes);
    files.delete(runtimeIdentityPath); validateRuntimeFiles(files, releaseVersion);
    const list = entries(files); const result: RuntimeIdentityV1 = { formatVersion: 1, releaseVersion, sourceRevision: options.identity.sourceRevision, buildKind: options.identity.buildKind, runtimeDigest: runtimeDigest(list), files: list };
    await writeFile(join(options.runtimeRoot, runtimeIdentityPath), canonicalJSON(result) + '\n'); return result;
  });
}
export async function verifyRuntime(runtimeRoot: string): Promise<RuntimeIdentityV1> { return typed(async () => verifyFrozen(await regularTree(runtimeRoot), releaseVersion)); }
export async function assembleSkill(options: { runtimeRoot: string; templateRoot: string; destination: string; identity: DistributionIdentity }): Promise<DistributionManifestV1> {
  return typed(async () => {
    validateIdentity(options.identity);
    for (const source of [options.runtimeRoot, options.templateRoot]) { const path = relative(resolve(source), resolve(options.destination)); check(isAbsolute(path) || path === '..' || path.startsWith('../'), 'DESTINATION_OVERLAP'); }
    const runtime = await regularTree(options.runtimeRoot); const frozen = verifyFrozen(runtime, releaseVersion);
    same(options.identity, { sourceRevision: frozen.sourceRevision, buildKind: frozen.buildKind }, 'SOURCE_IDENTITY');
    const templates = await regularTree(options.templateRoot);
    check([...templates.keys()].every(templatePath) && requiredTemplates.every(path => templates.has(path)), 'TEMPLATE_LAYOUT');
    const embedded = new Map([...runtime].filter(([path]) => path.startsWith('dist/managed/')).map(([path, bytes]) => [path.slice(13), bytes])); same(entries(templates), entries(embedded), 'TEMPLATE_CHANGED');
    const files: Files = new Map(templates); files.set('LICENSE', runtime.get('LICENSE')!);
    for (const [path, bytes] of runtime) files.set('runtime/cli/' + path, bytes);
    const list = entries(files); const result: DistributionManifestV1 = { formatVersion: 1, releaseVersion, ...options.identity, runtimeDigest: frozen.runtimeDigest, bundleDigest: bundleDigest(options.identity, frozen.runtimeDigest, list), files: list };
    const destination = resolve(options.destination); await mkdir(dirname(destination), { recursive: true });
    try { await lstat(destination); throw new DistributionError('DISTRIBUTION_DESTINATION_EXISTS'); } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
    const staging = destination + '.staging-' + randomUUID(); await mkdir(staging, { mode: 0o700 });
    try {
      for (const [path, bytes] of files) { await mkdir(dirname(join(staging, path)), { recursive: true }); await writeFile(join(staging, path), bytes, { mode: executableSkillPath(path) ? 0o755 : 0o644, flag: 'wx' }); }
      await writeFile(join(staging, 'bundle.json'), canonicalJSON(result) + '\n', { flag: 'wx' });
      await verifySkill(staging); await rename(staging, destination); return result;
    } catch (error) { await rm(staging, { recursive: true, force: true }); throw error; }
  });
}
export async function verifySkill(root: string): Promise<DistributionManifestV1> {
  return verifySkillVersion(root, releaseVersion);
}
export async function verifySkillVersion<Version extends DistributionVersion>(root: string, version: Version, allowPreWebKitRuntime = false): Promise<DistributionManifestV1<Version>> {
  return typed(async () => {
    const files = await regularTree(root); const manifest = validateManifest(manifestJSON(files.get('bundle.json')), 'skill', version); files.delete('bundle.json');
    check([...files.keys()].every(skillPath) && requiredTemplates.every(path => files.has(path)) && files.has('LICENSE'), 'SKILL_LAYOUT'); same(entries(files), manifest.files, 'BUNDLE_BYTES_CHANGED');
    const runtime = new Map([...files].filter(([path]) => path.startsWith('runtime/cli/')).map(([path, bytes]) => [path.slice(12), bytes]));
    const frozen = verifyFrozen(runtime, version, allowPreWebKitRuntime); same({ sourceRevision: manifest.sourceRevision, buildKind: manifest.buildKind, runtimeDigest: manifest.runtimeDigest }, { sourceRevision: frozen.sourceRevision, buildKind: frozen.buildKind, runtimeDigest: frozen.runtimeDigest }, 'SOURCE_IDENTITY');
    same(files.get('LICENSE')!.toString('base64'), runtime.get('LICENSE')!.toString('base64'), 'LICENSE_CHANGED');
    for (const [path, bytes] of files) if (templatePath(path)) check(bytes.equals(runtime.get('dist/managed/' + path) ?? Buffer.alloc(0)), 'TEMPLATE_CHANGED');
    check(bundleDigest({ sourceRevision: manifest.sourceRevision, buildKind: manifest.buildKind }, manifest.runtimeDigest, manifest.files, version) === manifest.bundleDigest, 'BUNDLE_DIGEST'); return manifest;
  });
}

// Build tooling shares the same descriptor-pinned, no-clobber Darwin primitive.
export { publishOwnedDirectory } from '../export/secure-publisher.js';
