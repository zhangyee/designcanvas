// Publish boundary: Node builtins only, no build, package manager or runtime execution.
import { readFileSync, writeFileSync, chmodSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join } from 'node:path';

try {
  const env = process.env; const directory = join(env.RUNNER_TEMP, 'designcanvas-publish');
  const audit = JSON.parse(readFileSync(join(directory, 'audit.json'), 'utf8'));
  const distribution = JSON.parse(readFileSync(join(directory, 'skill/distribution.json'), 'utf8'));
  const sha256 = path => createHash('sha256').update(readFileSync(path)).digest('hex');
  const { name, version } = JSON.parse(readFileSync(new URL('../packages/cli/package.json', import.meta.url), 'utf8'));
  if (name !== 'designcanvas-cli' || typeof version !== 'string' || !/^\d+\.\d+\.\d+(?:-[\w.-]+)?$/.test(version)) throw new Error('Unsupported release package');
  if (env.RELEASE_VERSION !== version || env.RELEASE_FILENAME !== `${name}-${version}.tgz` || env.RELEASE_SOURCE_REVISION !== env.GITHUB_SHA || !/^[a-f0-9]{40}$/.test(env.RELEASE_SOURCE_REVISION ?? '')) throw new Error('Source/version mismatch');
  const bindings = { tarballSha256: env.RELEASE_SHA256, runtimeDigest: env.RELEASE_RUNTIME_DIGEST };
  const skillBindings = { ...bindings, bundleDigest: env.RELEASE_BUNDLE_DIGEST, zipSha256: env.RELEASE_SKILL_ZIP_SHA256 };
  for (const [report, expected] of [[audit, bindings], [distribution, skillBindings]]) {
    if (report.ok !== true || report.buildKind !== 'release' || report.sourceFallback !== false || report.releaseVersion !== env.RELEASE_VERSION || report.sourceRevision !== env.RELEASE_SOURCE_REVISION) throw new Error('Release audit mismatch');
    for (const [key, value] of Object.entries(expected)) if (!/^[a-f0-9]{64}$/.test(value ?? '') || report[key] !== value) throw new Error('Artifact identity mismatch');
  }
  if (sha256(join(directory, env.RELEASE_FILENAME)) !== env.RELEASE_SHA256 || sha256(join(directory, 'skill', `designcanvas-${version}.zip`)) !== env.RELEASE_SKILL_ZIP_SHA256) throw new Error('Artifact bytes changed');
  const receipt = env.DESIGNCANVAS_ALPHA_RECEIPT_JSON;
  if (!receipt || Buffer.byteLength(receipt) > 65536 || !/^[a-f0-9]{64}$/.test(env.DESIGNCANVAS_ALPHA_RECEIPT_SHA256 ?? '')) throw new Error('Protected receipt missing');
  const path = join(directory, 'human-receipt.json'); writeFileSync(path, receipt, { mode: 0o600, flag: 'wx' }); chmodSync(path, 0o400);
} catch {
  process.stderr.write('Exact release CLI/Skill artifacts and protected receipt are required; do not publish\n'); process.exitCode = 1;
}
