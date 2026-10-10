import { spawnSync } from 'node:child_process';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { expect, it } from 'vitest';

it('runs init/status/doctor/open/PNG export from an audited tarball in a clean project without source-tree fallback', () => {
  const result = spawnSync(process.execPath, ['scripts/verify-pack.mjs'], { encoding: 'utf8', timeout: 180000, maxBuffer: 2 * 1024 * 1024 });
  expect(result.status, result.stdout + result.stderr).toBe(0);
  const report = JSON.parse(result.stdout);
  expect(report).toMatchObject({ schemaVersion: 1, ok: true, releaseVersion: '0.1.0', smoke: { init: 0, status: 0, doctor: 0, open: 0, export: 0, stop: 0 }, sourceFallback: false, native: { architectures: ['arm64', 'x86_64'], signature: 'adhoc' } });
  expect(report.inventory).toEqual(expect.arrayContaining(['dist/bin.js', 'dist/studio/index.html', 'dist/managed/SKILL.md', 'dist/native/designcanvas-exporter', 'LICENSE', 'README.md', 'package.json']));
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
