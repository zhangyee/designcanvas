import { spawnSync } from 'node:child_process';
import { mkdtemp, readFile, rm, mkdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { expect, it } from 'vitest';
import { createHash } from 'node:crypto';
const hash = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');
const run = (command: string, args: string[]) => spawnSync(command, args, { encoding: 'utf8', timeout: 120000, maxBuffer: 4 * 1024 * 1024 });
it('distributes a frozen CLI as identical movable directory, versioned ZIP and installer tree without rebuilding', async () => {
  const root = await mkdtemp(join(tmpdir(), 'dc-distribution-'));
  try {
    const packed = run('npm', ['pack', '--workspace', 'packages/cli', '--ignore-scripts', '--json', '--pack-destination', root]); expect(packed.status, packed.stderr).toBe(0);
    const tarball = join(root, JSON.parse(packed.stdout)[0].filename); const frozen = hash(await readFile(tarball));
    const destination = join(root, 'result');
    const assembly = run(process.execPath, ['scripts/pack-skill.mjs', '--tarball', tarball, '--destination', destination]);
    expect(assembly.status, assembly.stdout + assembly.stderr).toBe(0);
    const result = JSON.parse(assembly.stdout); expect(result).toMatchObject({ ok: true, releaseVersion: '0.2.0', tarballSha256: frozen, sourceFallback: false });
    expect(hash(await readFile(tarball))).toBe(frozen);
    const archive = join(destination, 'designcanvas-0.2.0.zip');
    const extracted = join(root, '中文 moved tree'); await mkdir(extracted);
    const unzip = run('unzip', ['-q', archive, '-d', extracted]); expect(unzip.status, unzip.stderr).toBe(0);
    for (const directory of [join(extracted, 'designcanvas'), join(destination, 'designcanvas'), join(destination, 'distribution/0.2.0/designcanvas')]) {
      const verified = run(process.execPath, ['scripts/verify-skill.mjs', '--directory', directory, '--zip', archive]); expect(verified.status, verified.stdout + verified.stderr).toBe(0);
      expect(JSON.parse(verified.stdout)).toMatchObject({ ok: true, bundleDigest: result.bundleDigest, runtimeDigest: result.runtimeDigest });
    }
    const repeated = run(process.execPath, ['scripts/pack-skill.mjs', '--tarball', tarball, '--destination', join(root, 'second')]); expect(repeated.status, repeated.stdout + repeated.stderr).toBe(0);
    expect(await readFile(join(root, 'second/designcanvas-0.2.0.zip'))).toEqual(await readFile(archive));
    await writeFile(join(extracted, 'designcanvas/runtime/cli/dist/bin.js'), 'corrupt');
    const corrupt = run(process.execPath, ['scripts/verify-skill.mjs', '--directory', join(extracted, 'designcanvas')]); expect(corrupt.status).toBe(1); expect(JSON.parse(corrupt.stdout).error.code).toMatch(/^DISTRIBUTION_/);
  } finally { await rm(root, { recursive: true, force: true }); }
}, 180000);
it('requires an explicit frozen artifact and never invokes a build as fallback', () => {
  const result = run(process.execPath, ['scripts/pack-skill.mjs', '--destination', resolve('dist/forbidden-implicit-build')]);
  expect(result.status).toBe(1); expect(result.stdout, 'machine-clean failure envelope is required').not.toBe(''); expect(JSON.parse(result.stdout).error.code).toBe('DISTRIBUTION_OPTIONS');
});
