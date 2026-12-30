import { createHash } from 'node:crypto';

export const releaseVersion = '0.1.0';
export type DistributionVersion = typeof releaseVersion | '0.2.0';
export interface DistributionFile { path: string; size: number; sha256: string }
export interface DistributionIdentity { sourceRevision: string; buildKind: 'release' | 'development' }
export interface DistributionManifestV1<Version extends DistributionVersion = typeof releaseVersion> extends DistributionIdentity {
  formatVersion: 1; releaseVersion: Version; bundleDigest: string; runtimeDigest: string; files: DistributionFile[];
}
export interface RuntimeIdentityV1<Version extends DistributionVersion = typeof releaseVersion> extends DistributionIdentity {
  formatVersion: 1; releaseVersion: Version; runtimeDigest: string; files: DistributionFile[];
}
export class DistributionError extends Error {
  constructor(readonly code: string, message = code) { super(message); this.name = 'DistributionError'; }
}
export function requireDistribution(value: unknown, code: string): asserts value {
  if (!value) throw new DistributionError('DISTRIBUTION_' + code);
}
export const sha256 = (value: string | Uint8Array): string => createHash('sha256').update(value).digest('hex');
// UTF-8, compact JSON, recursively sorted object keys, no trailing newline.
export function canonicalJSON(value: unknown): string {
  if (Array.isArray(value)) return '[' + value.map(canonicalJSON).join(',') + ']';
  if (value !== null && typeof value === 'object') return '{' + Object.keys(value).sort().map(key => JSON.stringify(key) + ':' + canonicalJSON((value as Record<string, unknown>)[key])).join(',') + '}';
  return JSON.stringify(value);
}
export const templatePaths = ['SKILL.md', 'references/brief-template.md', 'references/cli-contract.md', 'references/first-use.md', 'scripts/workflow.mjs', 'scripts/designcanvas.mjs'];
export const requiredTemplates = templatePaths;
export const webkitCapturePath = 'dist/designcanvas-webkit-capture';
export const requiredRuntime = ['dist/bootstrap.mjs', 'dist/bootstrap-runtime-modules.json', 'package.json', 'LICENSE', 'README.md', 'dist/bin.js', webkitCapturePath, 'dist/runtime-modules.json', 'dist/studio/index.html', 'dist/studio/runtime-modules.json', 'dist/licenses/runtime.json', 'dist/licenses/THIRD_PARTY_NOTICES', ...requiredTemplates.map(path => 'dist/managed/' + path)];
export const runtimeIdentityPath = 'dist/runtime-identity.json';
export const safePath = (path: string): boolean => typeof path === 'string' && path.length > 0 && !path.startsWith('/') && !/[\\\x00-\x1f\x7f]/.test(path) && path.split('/').every(part => part !== '' && part !== '.' && part !== '..');
export const templatePath = (path: string): boolean => templatePaths.includes(path);
export function runtimePath(path: string): boolean {
  return requiredRuntime.includes(path) || path === runtimeIdentityPath || path === 'dist/bootstrap.mjs' || path === 'dist/bootstrap-runtime-modules.json'
    || path.startsWith('dist/managed/') && templatePath(path.slice(13))
    || /^dist\/studio\/assets\/[A-Za-z0-9_-]+\.(?:js|css|woff2|svg)$/.test(path)
    || /^dist\/licenses\/node_modules\/(?:@[A-Za-z0-9_-]+\/)?[A-Za-z0-9_.-]+\/(?:licen[cs]e|copying|notice|copyright)(?:[._-][A-Za-z0-9_.-]+)?$/i.test(path);
}
export function skillPath(path: string): boolean { return path === 'LICENSE' || templatePath(path) || path.startsWith('runtime/cli/') && runtimePath(path.slice(12)); }
export const executionPath = (path: string): boolean => ['package.json', 'dist/bin.js', 'dist/bootstrap.mjs', webkitCapturePath, 'dist/studio/index.html'].includes(path) || path.startsWith('dist/studio/assets/');
export const executableSkillPath = (path: string): boolean => path === 'runtime/cli/dist/bin.js' || path === 'runtime/cli/' + webkitCapturePath;
export function runtimeDigest(files: DistributionFile[]): string {
  return sha256('designcanvas-runtime-v1\n' + canonicalJSON(files.filter(file => executionPath(file.path))));
}
export function bundleDigest(identity: DistributionIdentity, runtime: string, files: DistributionFile[], version: DistributionVersion = releaseVersion): string {
  return sha256('designcanvas-bundle-v1\n' + canonicalJSON({ formatVersion: 1, releaseVersion: version, ...identity, runtimeDigest: runtime, files }));
}
function exactKeys(value: Record<string, unknown>, expected: string[]): void { requireDistribution(Object.keys(value).sort().join(',') === expected.sort().join(','), 'MANIFEST_KEYS'); }
export function validateIdentity(value: unknown): asserts value is DistributionIdentity {
  requireDistribution(value !== null && typeof value === 'object', 'IDENTITY');
  const identity = value as DistributionIdentity;
  requireDistribution(typeof identity.sourceRevision === 'string' && /^[a-f0-9]{40}$/.test(identity.sourceRevision) && ['release', 'development'].includes(identity.buildKind), 'IDENTITY');
}
export function validateManifest(value: unknown, kind: 'skill'): DistributionManifestV1;
export function validateManifest(value: unknown, kind: 'runtime'): RuntimeIdentityV1;
export function validateManifest<Version extends DistributionVersion>(value: unknown, kind: 'skill', version: Version): DistributionManifestV1<Version>;
export function validateManifest<Version extends DistributionVersion>(value: unknown, kind: 'runtime', version: Version): RuntimeIdentityV1<Version>;
export function validateManifest(value: unknown, kind: 'skill' | 'runtime', version: DistributionVersion = releaseVersion): DistributionManifestV1<DistributionVersion> | RuntimeIdentityV1<DistributionVersion> {
  validateIdentity(value); const item = value as unknown as Record<string, unknown>;
  exactKeys(item, ['formatVersion', 'releaseVersion', 'sourceRevision', 'buildKind', 'runtimeDigest', 'files', ...(kind === 'skill' ? ['bundleDigest'] : [])]);
  requireDistribution(item.formatVersion === 1 && item.releaseVersion === version && typeof item.runtimeDigest === 'string' && /^[a-f0-9]{64}$/.test(item.runtimeDigest), 'MANIFEST_VERSION');
  requireDistribution(Array.isArray(item.files) && item.files.length > 0, 'MANIFEST_FILES');
  let previous = '';
  for (const file of item.files) {
    requireDistribution(file !== null && typeof file === 'object', 'MANIFEST_FILE'); exactKeys(file, ['path', 'size', 'sha256']);
    requireDistribution(safePath(file.path) && file.path > previous && (kind === 'skill' ? skillPath(file.path) : runtimePath(file.path) && file.path !== runtimeIdentityPath) && Number.isSafeInteger(file.size) && file.size >= 0 && typeof file.sha256 === 'string' && /^[a-f0-9]{64}$/.test(file.sha256), 'MANIFEST_FILE');
    previous = file.path;
  }
  if (kind === 'skill') requireDistribution(typeof item.bundleDigest === 'string' && /^[a-f0-9]{64}$/.test(item.bundleDigest), 'MANIFEST_DIGEST');
  return value as DistributionManifestV1<DistributionVersion> | RuntimeIdentityV1<DistributionVersion>;
}
