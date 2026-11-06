import { spawnSync } from 'node:child_process';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { existsSync } from 'node:fs';
import { expect, it } from 'vitest';

it('runs init/status/doctor/open/PNG export from an audited tarball in a clean project without source-tree fallback', () => {
  const result = spawnSync(process.execPath, ['scripts/verify-pack.mjs'], { encoding: 'utf8', timeout: 180000, maxBuffer: 2 * 1024 * 1024 });
  expect(result.status, result.stdout + result.stderr).toBe(0);
  const report = JSON.parse(result.stdout);
  expect(report).toMatchObject({ schemaVersion: 1, ok: true, releaseVersion: '0.2.0', smoke: { init: 0, status: 0, doctor: 0, open: 0, export: 0, stop: 0 }, sourceFallback: false, host: 'orca', humanGates: { orca: 'UNRUN', minimumMacOS: 'UNRUN', physicalIntel: 'UNRUN', claudeDesignSkill: 'UNRUN', windows: 'UNRUN', linux: 'UNRUN' } });
  expect(report.runtimeDigest).toMatch(/^[a-f0-9]{64}$/);
  expect(report.sourceRevision).toMatch(/^[a-f0-9]{40}$/);
  expect(['development', 'release']).toContain(report.buildKind);
  expect(report.inventory).toEqual(expect.arrayContaining(['dist/bin.js', 'dist/runtime-identity.json', 'dist/studio/index.html', 'dist/managed/SKILL.md', 'LICENSE', 'README.md', 'package.json']));
}, 200000);
it('rejects a tarball whose required distributor permission notice was changed after assembly', async () => {
  const temporary = await mkdtemp(join(tmpdir(), 'designcanvas-pack-notice-'));
  const run = (command: string, args: string[]) => { const result = spawnSync(command, args, { encoding: 'utf8', timeout: 120000 }); expect(result.status, result.stdout + result.stderr).toBe(0); return result; };
  try {
    let source = process.env.DESIGNCANVAS_PACK_TARBALL;
    if (!source) { const metadata = JSON.parse(run('npm', ['pack', '--workspace', 'packages/cli', '--ignore-scripts', '--json', '--pack-destination', temporary]).stdout); source = join(temporary, metadata[0].filename); }
    const audit = join(temporary, 'audit'); await mkdir(audit); run('tar', ['-xzf', resolve(source!), '-C', audit]);
    await writeFile(join(audit, 'package/dist/licenses/THIRD_PARTY_NOTICES'), 'Required permission notice was removed.\n');
    const changed = join(temporary, 'changed.tgz'); run('tar', ['-czf', changed, '-C', audit, 'package']);
    const result = spawnSync(process.execPath, ['scripts/verify-pack.mjs', '--tarball', changed], { encoding: 'utf8', timeout: 120000 });
    expect(result.status, result.stdout + result.stderr).toBe(1); expect(JSON.parse(result.stdout)).toMatchObject({ ok: false, error: { message: 'PACK_LICENSE_NOTICE_CHANGED' } });
  } finally { await rm(temporary, { recursive: true, force: true }); }
}, 200000);

it('ships only the public Orca CLI with no native workspace, scripts, or stale helper inventory', async () => {
  const pkg = JSON.parse(await readFile('package.json', 'utf8'));
  expect(pkg.scripts['build:native']).toBeUndefined();
  expect(pkg.scripts['test:native']).toBeUndefined();
  expect(existsSync('packages/native-exporter')).toBe(false);
  const cli = JSON.parse(await readFile('packages/cli/package.json', 'utf8'));
  expect(cli.version).toBe('0.2.0');
  expect(Object.keys({ ...cli.dependencies, ...cli.optionalDependencies, ...cli.peerDependencies })).toEqual([]);
  const pack = spawnSync('npm', ['pack', '--workspace', 'packages/cli', '--dry-run', '--json'], { encoding: 'utf8' });
  expect(pack.status, pack.stderr).toBe(0);
  expect(JSON.parse(pack.stdout)[0].files.map((file: any) => file.path).filter((path: string) => path.includes('/native/'))).toEqual([]);
});
