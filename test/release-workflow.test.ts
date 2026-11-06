import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { expect, it } from 'vitest';
import { humanReceipt, releaseRevision, releaseBundleDigest, releaseRuntimeDigest } from './fixtures/release-receipt.js';

function workflow() {
  const parsed = spawnSync('ruby', ['-rjson', '-ryaml', '-e', 'puts JSON.generate(YAML.load_file(ARGV[0]))', resolve('.github/workflows/release.yml')], { encoding: 'utf8' });
  if (parsed.status !== 0) throw new Error(parsed.stderr);
  return JSON.parse(parsed.stdout);
}

it('publishes the audited tarball to npm default latest, never an additional Alpha dist-tag', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'designcanvas-workflow-'));
  try {
    const bin = join(directory, 'bin'); await mkdir(bin); const argsFile = join(directory, 'publish-args.json');
    // The real workflow script runs; only the unauthorized network-write boundary is replaced.
    await writeFile(join(bin, 'npm'), `#!${process.execPath}\nrequire('node:fs').writeFileSync(process.env.PUBLISH_ARGS_FILE, JSON.stringify(process.argv.slice(2)));\n`, { mode: 0o700 });
    const step = workflow().jobs.publish.steps.find((entry: any) => entry.name?.startsWith('OIDC Trusted Publishing'));
    const result = spawnSync('bash', ['-c', step.run], { encoding: 'utf8', env: { ...process.env, PATH: bin + ':' + process.env.PATH, RUNNER_TEMP: directory, RELEASE_FILENAME: 'designcanvas-cli-0.2.0.tgz', PUBLISH_ARGS_FILE: argsFile } });
    expect(result.status, result.stderr).toBe(0);
    const args: string[] = JSON.parse(await readFile(argsFile, 'utf8'));
    expect(args.slice(0, 2)).toEqual(['publish', join(directory, 'designcanvas-publish/designcanvas-cli-0.2.0.tgz')]);
    const tag = args.indexOf('--tag'); expect(tag === -1 || args[tag + 1] === 'latest', args.join(' ')).toBe(true);
  } finally { await rm(directory, { recursive: true, force: true }); }
});

it.each(['exact', 'receipt-hash', 'receipt-source', 'receipt-version', 'receipt-tarball', 'audit-source', 'audit-version', 'artifact', 'current-source', 'missing-receipt', 'missing-pin', 'skill-zip', 'receipt-skill-zip', 'receipt-bundle', 'receipt-runtime', 'development', 'distribution-source', 'distribution-tarball', 'distribution-runtime', 'missing-protected-skill-pin'] as const)('enforces protected receipt and build-audit identity in the actual publish workflow: %s', async kind => {
  const directory = await mkdtemp(join(tmpdir(), 'designcanvas-workflow-'));
  try {
    const target = join(directory, 'designcanvas-publish'); await mkdir(target); await mkdir(join(target, 'skill'));
    const bytes = Buffer.from('Audited fixture tarball bytes'); const sha = createHash('sha256').update(bytes).digest('hex');
    await writeFile(join(target, 'designcanvas-cli-0.2.0.tgz'), kind === 'artifact' ? 'Different bytes' : bytes);
    const zip = Buffer.from('Synthetic complete Skill ZIP bytes'); const zipSha = createHash('sha256').update(zip).digest('hex');
    await writeFile(join(target, 'skill/designcanvas-0.2.0.zip'), kind === 'skill-zip' ? 'Different Skill bytes' : zip);
    await writeFile(join(target, 'skill/distribution.json'), JSON.stringify({ ok: true, formatVersion: 1, releaseVersion: '0.2.0', sourceRevision: kind === 'distribution-source' ? '0'.repeat(40) : releaseRevision, buildKind: kind === 'development' ? 'development' : 'release', tarballSha256: kind === 'distribution-tarball' ? '0'.repeat(64) : sha, zipSha256: zipSha, bundleDigest: releaseBundleDigest, runtimeDigest: kind === 'distribution-runtime' ? '0'.repeat(64) : releaseRuntimeDigest, sourceFallback: false }));
    await writeFile(join(target, 'audit.json'), JSON.stringify({ schemaVersion: 1, ok: true, releaseVersion: kind === 'audit-version' ? '0.3.0' : '0.2.0', sourceRevision: kind === 'audit-source' ? 'a'.repeat(40) : releaseRevision, tarballSha256: sha, buildKind: 'release', runtimeDigest: releaseRuntimeDigest, sourceFallback: false }));
    const receipt = humanReceipt(); receipt.tarballSha256 = sha; receipt.skillZipSha256 = zipSha;
    if(kind === 'receipt-skill-zip') receipt.skillZipSha256 = '0'.repeat(64);
    if(kind === 'receipt-bundle') receipt.bundleDigest = '0'.repeat(64);
    if(kind === 'receipt-runtime') receipt.runtimeDigest = '0'.repeat(64);
    if (kind === 'receipt-source') receipt.sourceRevision = 'a'.repeat(40);
    if (kind === 'receipt-version') receipt.releaseVersion = '0.3.0';
    if (kind === 'receipt-tarball') receipt.tarballSha256 = 'd'.repeat(64);
    const source = JSON.stringify(receipt); const pin = createHash('sha256').update(source).digest('hex');
    const step = workflow().jobs.publish.steps.find((entry: any) => entry.name === 'Enforce human gates and artifact identity without rebuilding');
    const result = spawnSync('bash', ['-c', step.run], { encoding: 'utf8', env: { ...process.env, RUNNER_TEMP: directory, RELEASE_FILENAME: 'designcanvas-cli-0.2.0.tgz', RELEASE_VERSION: '0.2.0', RELEASE_SOURCE_REVISION: releaseRevision, RELEASE_SHA256: sha, RELEASE_SKILL_ZIP_SHA256: kind === 'missing-protected-skill-pin' ? '' : zipSha, RELEASE_BUNDLE_DIGEST: releaseBundleDigest, RELEASE_RUNTIME_DIGEST: releaseRuntimeDigest, GITHUB_SHA: kind === 'current-source' ? 'a'.repeat(40) : releaseRevision, DESIGNCANVAS_ALPHA_RECEIPT_JSON: kind === 'missing-receipt' ? '' : source, DESIGNCANVAS_ALPHA_RECEIPT_SHA256: kind === 'missing-pin' ? '' : kind === 'receipt-hash' ? '0'.repeat(64) : pin } });
    expect(result.status, result.stdout + result.stderr).toBe(kind === 'exact' ? 0 : 1);
    if (kind === 'exact') {
      expect(await readFile(join(target, 'human-receipt.json'), 'utf8')).toBe(source);
      expect(JSON.parse(await readFile(join(target, 'human-binding.json'), 'utf8'))).toMatchObject({ ok: true, sourceRevision: releaseRevision, tarballSha256: sha, receiptSha256: pin });
    }
  } finally { await rm(directory, { recursive: true, force: true }); }
});
