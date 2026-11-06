import { spawnSync } from 'node:child_process';
import { mkdtemp, readFile, rm, mkdir, writeFile, lstat, readdir } from 'node:fs/promises';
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

it.each(['copy-failure', 'destination-race', 'staging-replacement'] as const)('publishes one complete output without clobber and permits retry: %s', async kind => {
  const root = await mkdtemp(join(tmpdir(), 'dc-atomic-pack-'));
  try {
    const packed = run('npm', ['pack', '--workspace', 'packages/cli', '--ignore-scripts', '--json', '--pack-destination', root]); expect(packed.status).toBe(0);
    const tarball = join(root, JSON.parse(packed.stdout)[0].filename); const destination = join(root, 'result');
    const hook = join(root, 'fault.mjs');
    await writeFile(hook, `import fs from 'node:fs'; import {syncBuiltinESMExports} from 'node:module'; import {dirname,join} from 'node:path';
const cp=fs.promises.cp; fs.promises.cp=async function(source,target,options){
 if(target.endsWith('/distribution/0.2.0/designcanvas')) {
  if(${JSON.stringify(kind)}==='copy-failure') throw new Error('synthetic copy failure');
  if(${JSON.stringify(kind)}==='destination-race') { await fs.promises.mkdir(${JSON.stringify(destination)},{recursive:true}); await fs.promises.writeFile(join(${JSON.stringify(destination)},'keep'),'unknown destination'); }
  if(${JSON.stringify(kind)}==='staging-replacement') { const stage=dirname(dirname(dirname(target))); await fs.promises.rename(stage,stage+'-moved'); await fs.promises.mkdir(stage,{mode:0o700}); await fs.promises.writeFile(join(stage,'keep'),'unknown staging'); throw new Error('synthetic staging replacement'); }
 }
 return cp.call(this,source,target,options);
}; syncBuiltinESMExports();`);
    const result = run(process.execPath, ['--import', hook, 'scripts/pack-skill.mjs', '--tarball', tarball, '--destination', destination]);
    expect(result.status, result.stdout).toBe(1);
    if(kind==='destination-race') { expect(await readdir(destination)).toEqual(['keep']); expect(await readFile(join(destination,'keep'),'utf8')).toBe('unknown destination'); }
    else {
      expect(await lstat(destination).catch(() => null), 'failed assembly must not expose destination').toBeNull();
      if(kind==='staging-replacement') { const names=await readdir(root); const stage=names.find(name => name.startsWith('.designcanvas-pack-') && !name.endsWith('-moved'))!; expect(await readFile(join(root,stage,'keep'),'utf8')).toBe('unknown staging'); }
      const retry=run(process.execPath,['scripts/pack-skill.mjs','--tarball',tarball,'--destination',destination]); expect(retry.status,retry.stdout).toBe(0);
      expect((await readdir(destination)).sort()).toEqual(['designcanvas','designcanvas-0.2.0.zip','distribution','distribution.json']);
    }
  } finally { await rm(root,{recursive:true,force:true}); }
},180000);
