import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtemp, mkdir, readFile, rename, rm, writeFile, lstat, cp, realpath } from 'node:fs/promises';
import { createReadStream } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { auditRuntime } from './check-licenses.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const assert = (condition, code) => { if (!condition) throw new Error(code); };
function run(command, args, options = {}) {
  const result = spawnSync(command, args, { encoding: 'utf8', timeout: 120000, maxBuffer: 4 * 1024 * 1024, ...options });
  assert(result.status === 0, 'PACK_SUBPROCESS_FAILED: ' + command); return result;
}
async function digest(path) { const hash = createHash('sha256'); for await (const chunk of createReadStream(path)) hash.update(chunk); return hash.digest('hex'); }
const allowed = path => ['dist/bootstrap.mjs', 'dist/bootstrap-runtime-modules.json', 'dist/managed/references/first-use.md', 'dist/managed/scripts/designcanvas.mjs', 'package.json', 'README.md', 'LICENSE', 'dist/bin.js', 'dist/designcanvas-webkit-capture', 'dist/runtime-identity.json', 'dist/runtime-modules.json', 'dist/studio/index.html', 'dist/studio/runtime-modules.json', 'dist/licenses/runtime.json', 'dist/licenses/THIRD_PARTY_NOTICES', 'dist/managed/SKILL.md', 'dist/managed/references/brief-template.md', 'dist/managed/references/cli-contract.md', 'dist/managed/scripts/workflow.mjs'].includes(path)
  || /^dist\/studio\/assets\/[A-Za-z0-9_-]+\.(?:js|css|woff2|svg)$/.test(path)
  || /^dist\/licenses\/node_modules\/(?:@[A-Za-z0-9_-]+\/)?[A-Za-z0-9_.-]+\/(?:licen[cs]e|copying|notice|copyright)(?:[._-][A-Za-z0-9_.-]+)?$/i.test(path);
const required = ['dist/managed/references/first-use.md', 'dist/managed/scripts/designcanvas.mjs', 'dist/bootstrap.mjs', 'dist/bootstrap-runtime-modules.json', 'package.json', 'README.md', 'LICENSE', 'dist/bin.js', 'dist/designcanvas-webkit-capture', 'dist/runtime-identity.json', 'dist/runtime-modules.json', 'dist/studio/index.html', 'dist/studio/runtime-modules.json', 'dist/licenses/runtime.json', 'dist/licenses/THIRD_PARTY_NOTICES', 'dist/managed/SKILL.md', 'dist/managed/references/brief-template.md', 'dist/managed/references/cli-contract.md', 'dist/managed/scripts/workflow.mjs'];

async function verify() {
  assert(process.platform === 'darwin', 'PACK_REQUIRES_MACOS');
  const args = process.argv.slice(2); assert(args.length === 0 || args.length === 2 && args[0] === '--tarball', 'INVALID_PACK_OPTIONS');
  const temporary = await mkdtemp(join(tmpdir(), 'designcanvas-pack-')); let cli; let opened = false; const smoke = {};
  try {
    let tarball = args[1] ?? process.env.DESIGNCANVAS_PACK_TARBALL;
    if (!tarball) { const packed = JSON.parse(run('npm', ['pack', '--workspace', 'packages/cli', '--ignore-scripts', '--json', '--pack-destination', temporary], { cwd: root }).stdout); assert(packed.length === 1, 'PACK_EXPECTED_ONE_TARBALL'); tarball = join(temporary, packed[0].filename); }
    tarball = resolve(tarball); const identity = await digest(tarball);
    const names = run('tar', ['-tzf', tarball]).stdout.trim().split('\n'); const listing = run('tar', ['-tvzf', tarball]).stdout.trim().split('\n');
    assert(listing.every(line => line[0] === '-' || line[0] === 'd'), 'PACK_LINK_OR_SPECIAL_FILE');
    assert(names.every(name => name.startsWith('package/') && !name.includes('..') && !/[\r\\]/.test(name)), 'PACK_UNSAFE_PATH');
    const inventory = names.filter(name => !name.endsWith('/')).map(name => name.slice('package/'.length)).sort();
    assert(new Set(inventory).size === inventory.length && inventory.every(allowed) && required.every(path => inventory.includes(path)), 'PACK_INVENTORY_INVALID');
    const unpack = join(temporary, 'audit'); await mkdir(unpack); run('tar', ['-xzf', tarball, '-C', unpack]); const archive = join(unpack, 'package');
    const { verifyRuntime } = await import('../dist/distribution/skill-bundle.mjs');
    const metadata = JSON.parse(await readFile(join(archive, 'package.json'), 'utf8'));
    assert(metadata.name === 'designcanvas-cli' && metadata.license === 'GPL-3.0-only' && !metadata.private && !Object.keys({ ...metadata.dependencies, ...metadata.optionalDependencies, ...metadata.peerDependencies }).length, 'PACK_NOT_SELF_CONTAINED');
    const licenses = JSON.parse(await readFile(join(archive, 'dist/licenses/runtime.json'), 'utf8'));
    const actual = auditRuntime(root); assert(JSON.stringify(licenses) === JSON.stringify(actual), 'PACK_LICENSE_CLOSURE_MISMATCH');
    for (const notice of new Set(licenses.packages.flatMap(dependency => dependency.notices))) {
      assert(inventory.includes('dist/licenses/' + notice), 'PACK_LICENSE_NOTICE_MISSING');
      assert(await digest(join(archive, 'dist/licenses', notice)) === await digest(join(root, notice)), 'PACK_LICENSE_NOTICE_CHANGED');
    }
    for (const moduleInventory of ['dist/runtime-modules.json', 'dist/studio/runtime-modules.json', ...(inventory.includes('dist/bootstrap.mjs') ? ['dist/bootstrap-runtime-modules.json'] : [])]) {
      const modules = JSON.parse(await readFile(join(archive, moduleInventory), 'utf8')); assert(modules.schemaVersion === 1 && Array.isArray(modules.packageLocations) && modules.packageLocations.every(path => licenses.packages.some(dependency => dependency.location === path)), 'PACK_UNLICENSED_MODULE');
    }
    const runtimeIdentity = await verifyRuntime(archive);
    const archiveRenderer = join(archive, 'dist/designcanvas-webkit-capture');
    assert(((await lstat(archiveRenderer)).mode & 0o111) === 0o111, 'PACK_WEBKIT_NOT_EXECUTABLE');
    for (const architecture of ['arm64', 'x86_64']) run('xcrun', ['lipo', archiveRenderer, '-verify_arch', architecture]);
    run('/usr/bin/codesign', ['--verify', '--strict', archiveRenderer]);
    const installation = join(temporary, 'install'); const project = join(temporary, 'project'); const runtime = join(temporary, 'runtime'); await Promise.all([mkdir(installation), mkdir(project), mkdir(runtime)]);
    run('npm', ['install', '--offline', '--ignore-scripts', '--no-audit', '--no-fund', '--package-lock=false', tarball], { cwd: installation });
    const fakeOrca = join(temporary, 'fake-orca.mjs'); const orcaLog = join(temporary, 'orca.jsonl');
    await cp(join(root, 'packages/cli/test/fixtures/fake-orca.mjs'), fakeOrca);
    const installed = join(installation, 'node_modules/designcanvas-cli'); const bin = join(installed, 'dist/bin.js'); const env = { ...process.env, DESIGNCANVAS_RUNTIME_ROOT: runtime, ORCA_CLI_COMMAND: fakeOrca, FAKE_ORCA_LOG: orcaLog, FAKE_ORCA_MODE: 'create', FAKE_ORCA_REDEEM: '1', FAKE_ORCA_PROJECT: await realpath(project) }; delete env.DESIGNCANVAS_DEV_ASSETS; delete env.DESIGNCANVAS_EXPORT_BACKEND; delete env.NODE_OPTIONS;
    cli = (words, input, expected = 0) => {
      const result = spawnSync(process.execPath, [bin, ...words, '--json', '--input', '-'], { cwd: project, env, input: JSON.stringify(input ?? { schemaVersion: 1 }), encoding: 'utf8', timeout: 60000, maxBuffer: 2 * 1024 * 1024 });
      let value; try { value = JSON.parse(result.stdout); } catch { throw new Error('PACK_SMOKE_NOT_MACHINE_CLEAN'); }
      if (result.status !== expected) {
        const errorCodes = [value.error?.code, ...(value.error?.details?.results ?? []).map(row => row.error?.code)].filter(code => typeof code === 'string' && /^[A-Z_]{1,60}$/.test(code));
        throw new Error('PACK_SMOKE_FAILED: ' + words.join(' ') + (errorCodes.length ? ' (' + [...new Set(errorCodes)].join(', ') + ')' : ''));
      }
      assert(value.schemaVersion === 1 && value.ok === (expected === 0), 'PACK_SMOKE_BAD_ENVELOPE'); return { value, status: result.status };
    };
    const application = join(project, 'application.txt'); await writeFile(application, 'Application source must stay unchanged.\n');
    smoke.init = cli(['init']).status; smoke.status = cli(['status']).status;
    const diagnosis = cli(['doctor']); smoke.doctor = diagnosis.status;
    for (const id of ['orca-cli', 'orca-runtime', 'orca-export-capability']) assert(diagnosis.value.data.checks.some(check => check.id === id && check.status === 'pass'), 'PACK_ORCA_CAPABILITY_MISSING');
    assert(diagnosis.value.data.checks.some(check => check.id === 'webkit-export-capability' && check.status === 'pass'), 'PACK_WEBKIT_CAPABILITY_MISSING');
    env.ORCA_CLI_COMMAND = join(temporary, 'missing-orca');
    try { const missing = cli(['doctor']); assert(missing.value.data.checks.some(check => check.id === 'orca-cli' && check.status === 'skip' && check.code === 'ORCA_UNAVAILABLE'), 'PACK_ORCA_REQUIRED'); } finally { env.ORCA_CLI_COMMAND = fakeOrca; }
    smoke.skill = cli(['skill', 'install']).status; assert(await readFile(join(project, '.agents/skills/designcanvas/SKILL.md'), 'utf8') === await readFile(join(installed, 'dist/managed/SKILL.md'), 'utf8'), 'PACK_SKILL_MISMATCH');
    const taskId = cli(['task', 'create'], { schemaVersion: 1, name: 'Pack smoke' }).value.data.taskId;
    const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64');
    const asset = cli(['transaction', 'apply'], { schemaVersion: 1, taskId, baseTaskRevision: 0, operations: [{ type: 'asset.import', encoding: 'base64', mediaType: 'image/png', data: png.toString('base64') }] }).value.data.importedAssets[0].object;
    const variant = cli(['variant', 'create'], { schemaVersion: 1, taskId, baseTaskRevision: 1 }).value.data.id;
    const board = cli(['artboard', 'create'], { schemaVersion: 1, taskId, baseTaskRevision: 2, variantId: variant, artboards: [{ name: 'Smoke', semanticSlot: 'smoke', width: 80, height: 60, html: '<main><img width="10" height="10" src="/assets/' + asset + '"><p>Pack</p></main>' }] }).value.data.results[0].data.artboardId;
    opened = true; const opening = cli(['open'], { schemaVersion: 1, taskId }); smoke.open = opening.status;
    assert(opening.value.data.browserPageId === 'page-1' && Number.isInteger(opening.value.data.port) && !JSON.stringify(opening.value).includes('/open?t='), 'PACK_OPEN_CONTRACT_INVALID');
    const browser = JSON.parse(await readFile(orcaLog + '.state', 'utf8')); const url = new URL(browser.url); const cookie = browser.cookie;
    assert(url.hostname === '127.0.0.1' && url.port === String(opening.value.data.port), 'PACK_NOT_LOOPBACK'); assert(cookie, 'PACK_NO_SESSION');
    assert(browser.redemption?.status === 303 && browser.redemption?.replayStatus === 401, 'PACK_OPEN_TOKEN_INVALID');
    const artifacts = await readFile(orcaLog, 'utf8') + await readFile(orcaLog + '.state', 'utf8');
    assert(!/\/open\?t=(?!REDACTED)[^\s"']+/.test(artifacts), 'PACK_OPEN_TOKEN_LEAK');
    assert(((await lstat(orcaLog + '.state')).mode & 0o777) === 0o600, 'PACK_SESSION_NOT_PRIVATE');
    const studio = await fetch(url, { headers: { cookie } }); const html = await studio.text(); assert(studio.status === 200, 'PACK_STUDIO_UNAVAILABLE');
    const script = html.match(/src="(\/studio-assets\/assets\/[A-Za-z0-9_-]+\.js)"/)?.[1]; assert(script && (await fetch(url.origin + script, { headers: { cookie } })).status === 200, 'PACK_STUDIO_SCRIPT_UNAVAILABLE');
    const response = await fetch(url.origin + '/assets/' + asset, { headers: { cookie } }); assert(response.status === 200 && createHash('sha256').update(Buffer.from(await response.arrayBuffer())).digest('hex') === asset, 'PACK_LOCAL_ASSET_UNAVAILABLE');
    const studioIndex = join(installed, 'dist/studio/index.html'); await rename(studioIndex, studioIndex + '.hidden'); try { assert((await fetch(url.origin + '/studio?taskId=' + taskId, { headers: { cookie } })).status === 400, 'PACK_SOURCE_FALLBACK'); } finally { await rename(studioIndex + '.hidden', studioIndex); }
    const onlineDoctor = cli(['doctor']); assert(onlineDoctor.value.data.checks.some(check => check.id === 'server-health' && check.status === 'pass'), 'PACK_RUNTIME_UNHEALTHY');
    smoke.stop = cli(['stop']).status; opened = false; assert(!cli(['status']).value.data.running, 'PACK_SERVER_LEAK');
    env.ORCA_CLI_COMMAND = join(temporary, 'missing-orca');
    try {
      smoke.export = cli(['export', 'png'], { schemaVersion: 1, taskId, outputDirectory: join(temporary, 'exports') }).status;
      const pdf = cli(['export', 'pdf'], { schemaVersion: 1, taskId, outputDirectory: join(temporary, 'exports'), pdfLayout: 'canvas', canvasPresentation: { theme: 'dark', zoom: 0.5 }, includeManifest: false });
      assert(pdf.value.data.pageCount === 1 && pdf.value.data.results[0]?.ok, 'PACK_WEBKIT_CANVAS_PDF_FAILED');
      smoke.exportCanvas = pdf.status;
    } finally { env.ORCA_CLI_COMMAND = fakeOrca; }
    const rendered = await readFile(join(temporary, 'exports', board + '.png')); assert(rendered.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])) && rendered.readUInt32BE(16) === 80 && rendered.readUInt32BE(20) === 60, 'PACK_PNG_INVALID');
    assert(await readFile(application, 'utf8') === 'Application source must stay unchanged.\n', 'PACK_APPLICATION_MUTATED');
    assert(await digest(tarball) === identity, 'PACK_TARBALL_CHANGED');
    return { schemaVersion: 1, ok: true, releaseVersion: metadata.version, tarballSha256: identity, runtimeDigest: runtimeIdentity.runtimeDigest, buildKind: runtimeIdentity.buildKind, sourceRevision: runtimeIdentity.sourceRevision, inventory, smoke, sourceFallback: false, host: 'orca', exportBackend: 'webkit', supportedPlatform: { os: 'darwin', minimumMacOS: '14.0', architectures: ['arm64', 'x64'] }, humanGates: { orca: 'UNRUN', minimumMacOS: 'UNRUN', physicalIntel: 'UNRUN', claudeDesignSkill: 'UNRUN', windows: 'UNRUN', linux: 'UNRUN' } };
  } finally {
    if (opened && cli) { try { cli(['stop']); } catch { process.stderr.write('PACK_SERVER_STOP_FAILED: inspect isolated smoke runtime\n'); } }
    await rm(temporary, { recursive: true, force: true });
  }
}
try { process.stdout.write(JSON.stringify(await verify()) + '\n'); }
catch (error) { process.stdout.write(JSON.stringify({ schemaVersion: 1, ok: false, error: { code: 'PACK_VERIFICATION_FAILED', message: error instanceof Error ? error.message : 'Package verification failed' } }) + '\n'); process.exitCode = 1; }
