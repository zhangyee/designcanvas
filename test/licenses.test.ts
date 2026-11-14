import { spawnSync } from 'node:child_process';
import { mkdtemp, mkdir, readFile, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { expect, it } from 'vitest';
import { auditRuntime, runtimeInventoryPlugin } from '../scripts/check-licenses.mjs';

async function licenseFixture(license: unknown = 'MIT', installedVersion = '1.0.0') {
  const root = await mkdtemp(join(tmpdir(), 'designcanvas-licenses-'));
  await mkdir(join(root, 'packages/cli'), { recursive: true }); await mkdir(join(root, 'node_modules/example'), { recursive: true });
  await writeFile(join(root, 'package.json'), JSON.stringify({ name: 'fixture', license: 'GPL-3.0-only', workspaces: ['packages/*'] }));
  await writeFile(join(root, 'LICENSE'), 'fixture project license');
  await writeFile(join(root, 'packages/cli/package.json'), JSON.stringify({ name: 'designcanvas-cli', version: '0.1.0', license: 'GPL-3.0-only', dependencies: { example: '1.0.0' } }));
  await writeFile(join(root, 'node_modules/example/package.json'), JSON.stringify({ name: 'example', version: installedVersion, ...(license === null ? {} : { license }) }));
  await writeFile(join(root, 'node_modules/example/LICENSE'), 'Copyright (c) fixture author. MIT License.');
  await writeFile(join(root, 'package-lock.json'), JSON.stringify({ lockfileVersion: 3, packages: { '': { name: 'fixture', license: 'GPL-3.0-only' }, 'packages/cli': { name: 'designcanvas-cli', version: '0.1.0', license: 'GPL-3.0-only' }, 'node_modules/example': { version: '1.0.0', ...(license === null ? {} : { license }) } } }));
  return root;
}
const scan = (root: string) => spawnSync(process.execPath, [resolve('scripts/check-licenses.mjs'), '--root', root, '--json'], { encoding: 'utf8' });
it('audits the installed lockfile/workspace runtime closure deterministically without network access', async () => {
  const root = await licenseFixture(); try {
    const first = scan(root); expect(first.status, first.stderr).toBe(0); expect(scan(root).stdout).toBe(first.stdout);
    expect(JSON.parse(first.stdout)).toMatchObject({ schemaVersion: 1, ok: true, packages: expect.arrayContaining([expect.objectContaining({ name: 'example', version: '1.0.0', license: 'MIT' })]) });
  } finally { await rm(root, { recursive: true, force: true }); }
});
it.each([null, 'UNKNOWN', 'GPL-2.0-only', 'MIT OR LicenseRef-proprietary', 'MIT WITH Classpath-exception-2.0', { type: 'MIT' }])('fails closed on missing, unknown or GPL-incompatible metadata: %j', async license => {
  const root = await licenseFixture(license); try { const result = scan(root); expect(result.status, result.stdout + result.stderr).toBe(1); expect(JSON.parse(result.stdout)).toMatchObject({ ok: false, error: { code: 'LICENSE_AUDIT_FAILED' } }); } finally { await rm(root, { recursive: true, force: true }); }
});
it('rejects installed dependency drift from the exact lockfile', async () => {
  const root = await licenseFixture('MIT', '2.0.0'); try { const result = scan(root); expect(result.status, result.stdout + result.stderr).toBe(1); expect(JSON.parse(result.stdout)).toMatchObject({ ok: false, error: { code: 'LICENSE_AUDIT_FAILED' } }); } finally { await rm(root, { recursive: true, force: true }); }
});
it.each(['packages/cli/dist/runtime-modules.json', 'packages/cli/dist/bootstrap-runtime-modules.json', 'packages/studio/dist/runtime-modules.json'])('uses explicit current contributors while the default audit still rejects stale %s', async inventory => {
  const root = await licenseFixture(); try {
    await mkdir(join(root, inventory, '..'), { recursive: true });
    await writeFile(join(root, inventory), JSON.stringify({ schemaVersion: 1, packageLocations: ['node_modules/removed'] }));
    expect(auditRuntime(root, { bundleLocations: ['node_modules/example'] }).packages).toEqual(expect.arrayContaining([expect.objectContaining({ name: 'example', redistributed: true })]));
    expect(auditRuntime(root, { bundleLocations: [] }).packages).toEqual(expect.arrayContaining([expect.objectContaining({ name: 'example', redistributed: false })]));
    expect(() => auditRuntime(root)).toThrow(/ENOENT/);
    const plugin = runtimeInventoryPlugin(root); const emissions: any[] = [];
    plugin.generateBundle.call({ emitFile(value: unknown) { emissions.push(value); } }, {}, { chunk: { type: 'chunk', modules: { [join(root, 'node_modules/example/index.js')]: {} } } });
    expect(JSON.parse(emissions[0].source).packageLocations).toEqual(['node_modules/example']);
  } finally { await rm(root, { recursive: true, force: true }); }
});
it('leaves explicit contributor arrays unchanged across deterministic repeated audits', async () => {
  const root = await licenseFixture(); try {
    await mkdir(join(root, 'packages/cli/dist'), { recursive: true });
    await writeFile(join(root, 'packages/cli/dist/runtime-modules.json'), JSON.stringify({ schemaVersion: 1, packageLocations: ['packages/cli'] }));
    const locations = ['node_modules/example', 'node_modules/example'];
    const first = auditRuntime(root, { bundleLocations: locations });
    expect(locations).toEqual(['node_modules/example', 'node_modules/example']);
    expect(JSON.stringify(auditRuntime(root, { bundleLocations: locations }))).toBe(JSON.stringify(first));
    expect(first.packages).toEqual(expect.arrayContaining([expect.objectContaining({ name: 'designcanvas-cli', redistributed: false }), expect.objectContaining({ name: 'example', redistributed: true })]));
  } finally { await rm(root, { recursive: true, force: true }); }
});
it('attributes bundled modules through nameless ESM package-boundary metadata to the real locked package', async () => {
  const root = await licenseFixture(); try {
    await mkdir(join(root, 'node_modules/example/lib/esm'), { recursive: true }); await writeFile(join(root, 'node_modules/example/lib/esm/package.json'), '{"type":"module"}');
    const emissions: any[] = []; const plugin = runtimeInventoryPlugin(root);
    plugin.generateBundle.call({ emitFile(value: unknown) { emissions.push(value); } }, {}, { chunk: { type: 'chunk', modules: { [join(root, 'node_modules/example/lib/esm/index.js')]: {} } } });
    expect(JSON.parse(emissions[0].source).packageLocations).toEqual(['node_modules/example']);
  } finally { await rm(root, { recursive: true, force: true }); }
});
it('resolves shared module directories and newly named nested owners afresh for each bundle', async () => {
  const root = await licenseFixture(); try {
    const nested = join(root, 'node_modules/example/lib/esm');
    await mkdir(nested, { recursive: true });
    await writeFile(join(nested, 'package.json'), '{"type":"module"}');
    const emissions: any[] = []; const plugin = runtimeInventoryPlugin(root);
    const context = { emitFile(value: unknown) { emissions.push(value); } };
    const bundle = {
      first: { type: 'chunk', modules: { [join(nested, 'index.js')]: {}, [join(nested, 'shared.js') + '?commonjs']: {} } },
      second: { type: 'chunk', modules: { [join(nested, 'shared.js')]: {}, [join(root, 'node_modules/example/index.js')]: {} } },
    };
    plugin.generateBundle.call(context, {}, bundle);
    expect(JSON.parse(emissions[0].source).packageLocations).toEqual(['node_modules/example']);
    await writeFile(join(nested, 'package.json'), JSON.stringify({ name: 'nested', version: '1.0.0', license: 'MIT' }));
    await writeFile(join(nested, 'LICENSE'), 'Nested package MIT license');
    const lock = JSON.parse(await readFile(join(root, 'package-lock.json'), 'utf8'));
    lock.packages['node_modules/example/lib/esm'] = { version: '1.0.0', license: 'MIT' };
    await writeFile(join(root, 'package-lock.json'), JSON.stringify(lock));
    plugin.generateBundle.call(context, {}, bundle);
    expect(JSON.parse(emissions[1].source).packageLocations).toEqual(['node_modules/example', 'node_modules/example/lib/esm']);
    await rm(join(nested, 'LICENSE'));
    expect(() => plugin.generateBundle.call(context, {}, bundle)).toThrow(/no distributable license notice/);
    expect(emissions).toHaveLength(2);
  } finally { await rm(root, { recursive: true, force: true }); }
});
it('fails closed when actually bundled contents have SPDX metadata but no distributable license notice', async () => {
  const root = await licenseFixture(); try {
    await rm(join(root, 'node_modules/example/LICENSE'));
    expect(() => auditRuntime(root, { bundleLocations: ['node_modules/example'] })).toThrow();
  } finally { await rm(root, { recursive: true, force: true }); }
});
async function noticeFixture() {
  const root = await licenseFixture();
  await mkdir(join(root, 'node_modules/croact/dist'), { recursive: true }); await mkdir(join(root, 'scripts'));
  await writeFile(join(root, 'node_modules/croact/package.json'), JSON.stringify({ name: 'croact', version: '1.0.4', license: 'MIT' }));
  await writeFile(join(root, 'node_modules/croact/dist/croact.esm.js'), await readFile(resolve('node_modules/croact/dist/croact.esm.js')));
  await writeFile(join(root, 'THIRD_PARTY_NOTICES'), await readFile(resolve('THIRD_PARTY_NOTICES')));
  await writeFile(join(root, 'scripts/license-notice-evidence.json'), await readFile(resolve('scripts/license-notice-evidence.json')));
  const lock = JSON.parse(await readFile(join(root, 'package-lock.json'), 'utf8')); lock.packages['node_modules/croact'] = { version: '1.0.4', license: 'MIT' }; await writeFile(join(root, 'package-lock.json'), JSON.stringify(lock));
  return root;
}
it('records pinned distributor notices only for actual bundled contents, without claiming an upstream LICENSE', async () => {
  const root = await noticeFixture(); try {
    expect(auditRuntime(root, { bundleLocations: ['node_modules/croact'] }).packages).toEqual(expect.arrayContaining([expect.objectContaining({ name: 'croact', redistributed: true, notices: ['THIRD_PARTY_NOTICES'] })]));
  } finally { await rm(root, { recursive: true, force: true }); }
});
it.each(['source', 'notice', 'version'] as const)('rejects drift in pinned bundled notice evidence: %s', async kind => {
  const root = await noticeFixture(); try {
    if (kind === 'source') await writeFile(join(root, 'node_modules/croact/dist/croact.esm.js'), 'changed source with different copyright');
    else if (kind === 'notice') await writeFile(join(root, 'THIRD_PARTY_NOTICES'), 'missing permission notice');
    else { const pins = JSON.parse(await readFile(join(root, 'scripts/license-notice-evidence.json'), 'utf8')); pins.packages[0].version = '1.0.5'; await writeFile(join(root, 'scripts/license-notice-evidence.json'), JSON.stringify(pins)); }
    expect(() => auditRuntime(root, { bundleLocations: ['node_modules/croact'] })).toThrow();
  } finally { await rm(root, { recursive: true, force: true }); }
});
it('accounts for the real runtime closure and project GPL evidence covering the managed Skill', async () => {
  const report = auditRuntime();
  expect(report.projectLicense).toBe('GPL-3.0-only');
  expect(await readFile(resolve('packages/cli/LICENSE'))).toEqual(await readFile(resolve('LICENSE')));
  expect(report.packages).toEqual(expect.arrayContaining([expect.objectContaining({ name: 'designcanvas-cli', license: 'GPL-3.0-only' }), expect.objectContaining({ name: 'pdf-lib', version: '1.17.1', license: 'MIT', redistributed: true })]));
  expect(report.packages.map(item => item.name)).not.toContain('@designcanvas/native-exporter');
});
it('accepts the pinned PDF compression dependency MIT and Zlib expression', async () => {
  const root = await licenseFixture('(MIT AND Zlib)');
  try { const result = scan(root); expect(result.status, result.stdout + result.stderr).toBe(0); expect(JSON.parse(result.stdout).packages).toEqual(expect.arrayContaining([expect.objectContaining({ license: '(MIT AND Zlib)' })])); }
  finally { await rm(root, { recursive: true, force: true }); }
});
it('audits actual bootstrap contributors in a separate inventory without replacing the CLI inventory', async () => {
  const root = await licenseFixture();
  try {
    await mkdir(join(root, 'packages/cli/dist'), { recursive: true });
    await writeFile(join(root, 'packages/cli/dist/runtime-modules.json'), '{"schemaVersion":1,"packageLocations":["packages/cli"]}');
    await writeFile(join(root, 'packages/cli/dist/bootstrap-runtime-modules.json'), '{"schemaVersion":1,"packageLocations":["node_modules/example"]}');
    const report = auditRuntime(root);
    expect(report.packages).toEqual(expect.arrayContaining([expect.objectContaining({ name: 'example', redistributed: true })]));
  } finally { await rm(root, { recursive: true, force: true }); }
});
