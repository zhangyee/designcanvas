import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { expect, it } from 'vitest';
import { releaseRevision, releaseBundleDigest, releaseRuntimeDigest } from './fixtures/release-receipt.js';

function workflow() {
  const parsed = spawnSync('ruby', ['-rjson', '-ryaml', '-e', 'puts JSON.generate(YAML.load_file(ARGV[0]))', resolve('.github/workflows/release.yml')], { encoding: 'utf8' });
  if (parsed.status !== 0) throw new Error(parsed.stderr);
  return JSON.parse(parsed.stdout);
}

it.each([
  { bootstrap: false, command: ['publish'], token: true },
  { bootstrap: true, command: ['stage', 'publish'], token: true },
  { bootstrap: true, command: ['stage', 'publish'], token: false },
])('releases the audited tarball with bootstrap=$bootstrap and stage token=$token', async ({ bootstrap, command, token }) => {
  const directory = await mkdtemp(join(tmpdir(), 'designcanvas-workflow-'));
  try {
    const bin = join(directory, 'bin');
    await mkdir(bin);
    const argsFile = join(directory, 'publish-args.json');
    await writeFile(join(bin, 'npm'), `#!${process.execPath}\nrequire('node:fs').writeFileSync(process.env.PUBLISH_ARGS_FILE, JSON.stringify({ args: process.argv.slice(2), hasToken: Boolean(process.env.NODE_AUTH_TOKEN), hasNpmToken: Boolean(process.env.NPM_TOKEN) }));\n`, { mode: 0o700 });
    const { steps } = workflow().jobs.publish;
    const step = steps.find((entry: any) => entry.name?.startsWith(bootstrap ? 'Stage the first npm release' : 'OIDC Trusted Publishing'));
    expect(step.if).toContain(`vars.DESIGNCANVAS_NPM_BOOTSTRAP ${bootstrap ? '==' : '!='} 'true'`);
    const summary = join(directory, 'summary.md');
    const result = spawnSync('bash', ['-c', step.run], {
      encoding: 'utf8',
      env: {
        ...process.env, PATH: bin + ':' + process.env.PATH, RUNNER_TEMP: directory,
        RELEASE_FILENAME: 'designcanvas-cli-0.1.0.tgz', RELEASE_VERSION: '0.1.0',
        GITHUB_STEP_SUMMARY: summary, PUBLISH_ARGS_FILE: argsFile,
        NODE_AUTH_TOKEN: token ? 'fixture-stage-token' : '', NPM_TOKEN: bootstrap ? '' : 'fixture-token',
      },
    });
    if (!token) {
      expect(result.status).toBe(1);
      expect(result.stderr).toContain('DESIGNCANVAS_NPM_STAGE_TOKEN');
      await expect(readFile(argsFile)).rejects.toMatchObject({ code: 'ENOENT' });
      return;
    }
    expect(result.status, result.stderr).toBe(0);
    expect(JSON.parse(await readFile(argsFile, 'utf8'))).toEqual({
      args: [...command, join(directory, 'designcanvas-publish', 'designcanvas-cli-0.1.0.tgz'), '--ignore-scripts', '--provenance', '--access', 'public', '--tag', 'latest'],
      hasToken: bootstrap,
      hasNpmToken: false,
    });
    if (bootstrap) expect(await readFile(summary, 'utf8')).toContain('Staged `designcanvas-cli@0.1.0`');
  } finally { await rm(directory, { recursive: true, force: true }); }
});

it('verifies the downloaded artifact in alpha-release before either npm command', () => {
  const { jobs } = workflow();
  expect(jobs.publish).toMatchObject({ needs: 'build-audit', environment: 'alpha-release' });
  const steps = jobs.publish.steps;
  const download = steps.findIndex((step: any) => step.uses?.startsWith('actions/download-artifact@'));
  const verify = steps.findIndex((step: any) => step.run === 'node scripts/check-release-artifacts.mjs');
  expect(download).toBeGreaterThanOrEqual(0);
  expect(steps[download].with['artifact-ids']).toContain('needs.build-audit.outputs.artifact-id');
  expect(verify).toBeGreaterThan(download);
  expect(steps[verify].if).toBeUndefined();
  expect(steps[verify]['continue-on-error']).toBeUndefined();
  for (const command of ['npm publish', 'npm stage publish']) {
    expect(steps.findIndex((step: any) => step.run?.includes(command))).toBeGreaterThan(verify);
  }
});

it.each([
  'exact', 'audit-source', 'audit-version', 'artifact', 'current-source', 'skill-zip', 'development',
  'distribution-source', 'distribution-tarball', 'distribution-runtime', 'distribution-bundle',
  'missing-skill-pin', 'missing-tarball-pin', 'missing-runtime-pin', 'missing-bundle-pin', 'wrong-filename',
] as const)('checks the audited release without a manual receipt: %s', async kind => {
  const directory = await mkdtemp(join(tmpdir(), 'designcanvas-workflow-'));
  try {
    const target = join(directory, 'designcanvas-publish'); await mkdir(target); await mkdir(join(target, 'skill'));
    const bytes = Buffer.from('Audited fixture tarball bytes'); const sha = createHash('sha256').update(bytes).digest('hex');
    await writeFile(join(target, 'designcanvas-cli-0.1.0.tgz'), kind === 'artifact' ? 'Different bytes' : bytes);
    const zip = Buffer.from('Synthetic complete Skill ZIP bytes'); const zipSha = createHash('sha256').update(zip).digest('hex');
    await writeFile(join(target, 'skill/designcanvas-0.1.0.zip'), kind === 'skill-zip' ? 'Different Skill bytes' : zip);
    await writeFile(join(target, 'skill/distribution.json'), JSON.stringify({ ok: true, formatVersion: 1, releaseVersion: '0.1.0', sourceRevision: kind === 'distribution-source' ? '0'.repeat(40) : releaseRevision, buildKind: kind === 'development' ? 'development' : 'release', tarballSha256: kind === 'distribution-tarball' ? '0'.repeat(64) : sha, zipSha256: zipSha, bundleDigest: kind === 'distribution-bundle' ? '0'.repeat(64) : releaseBundleDigest, runtimeDigest: kind === 'distribution-runtime' ? '0'.repeat(64) : releaseRuntimeDigest, sourceFallback: false }));
    await writeFile(join(target, 'audit.json'), JSON.stringify({ schemaVersion: 1, ok: true, releaseVersion: kind === 'audit-version' ? '0.3.0' : '0.1.0', sourceRevision: kind === 'audit-source' ? 'a'.repeat(40) : releaseRevision, tarballSha256: sha, buildKind: 'release', runtimeDigest: releaseRuntimeDigest, sourceFallback: false }));
    const step = workflow().jobs.publish.steps.find((entry: any) => entry.run === 'node scripts/check-release-artifacts.mjs');
    const result = spawnSync('bash', ['-c', step.run], {
      encoding: 'utf8',
      env: {
        PATH: process.env.PATH, RUNNER_TEMP: directory,
        RELEASE_FILENAME: kind === 'wrong-filename' ? 'different.tgz' : 'designcanvas-cli-0.1.0.tgz',
        RELEASE_VERSION: '0.1.0', RELEASE_SOURCE_REVISION: releaseRevision,
        RELEASE_SHA256: kind === 'missing-tarball-pin' ? '' : sha,
        RELEASE_SKILL_ZIP_SHA256: kind === 'missing-skill-pin' ? '' : zipSha,
        RELEASE_BUNDLE_DIGEST: kind === 'missing-bundle-pin' ? '' : releaseBundleDigest,
        RELEASE_RUNTIME_DIGEST: kind === 'missing-runtime-pin' ? '' : releaseRuntimeDigest,
        GITHUB_SHA: kind === 'current-source' ? 'a'.repeat(40) : releaseRevision,
      },
    });
    expect(result.status, result.stdout + result.stderr).toBe(kind === 'exact' ? 0 : 1);
  } finally { await rm(directory, { recursive: true, force: true }); }
});
