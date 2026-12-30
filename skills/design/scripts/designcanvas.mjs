#!/usr/bin/env node
// This portable outer entry uses only Node builtins until its fixed helper is checked.
import { constants } from 'node:fs';
import { lstat, mkdtemp, open, readFile, rm } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';
const releaseVersion = '0.1.0';
const fail = (code, message) => { throw Object.assign(new Error(message), { code }); };
const canonical = value => Array.isArray(value) ? '[' + value.map(canonical).join(',') + ']' : value && typeof value === 'object' ? '{' + Object.keys(value).sort().map(key => JSON.stringify(key) + ':' + canonical(value[key])).join(',') + '}' : JSON.stringify(value);
async function regular(root, relative) {
  let path = root;
  for (const part of ['', ...relative.split('/')]) {
    path = part ? join(path, part) : path; const stat = await lstat(path);
    if (stat.isSymbolicLink() || (path === join(root, relative) ? !stat.isFile() || stat.nlink !== 1 : !stat.isDirectory())) fail('DISTRIBUTION_ENTRY_PATH', 'Unsafe runtime path; restore the complete Skill or rebuild this checkout');
  }
  const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const before = await handle.stat(); const bytes = await handle.readFile(); const after = await handle.stat();
    if (!before.isFile() || before.nlink !== 1 || before.ino !== after.ino || before.size !== after.size || before.mtimeMs !== after.mtimeMs) fail('DISTRIBUTION_ENTRY_CHANGED', 'Runtime changed while loading; retry after the build finishes');
    return bytes;
  } finally { await handle.close(); }
}
function argumentsFor(args) {
  const words = []; const seen = new Set(); let projectRoot = process.cwd();
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg.startsWith('-')) {
      if (seen.has(arg)) fail('INVALID_ARGUMENTS', 'Duplicate CLI option'); seen.add(arg);
      if (arg === '--json') continue;
      if (!['--project', '--input', '--task'].includes(arg)) fail('INVALID_ARGUMENTS', 'Unknown option; use the documented CLI flags');
      const value = args[++i]; if (!value || value.startsWith('--')) fail('INVALID_ARGUMENTS', arg + ' requires a value');
      if (arg === '--project') projectRoot = resolve(value);
      if (arg === '--task' && !/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(value)) fail('INVALID_ARGUMENTS', '--task requires a task UUID');
    } else words.push(arg);
  }
  return { command: words.join(' '), projectRoot };
}
async function registrySkill() {
  const cwd = await mkdtemp(join(tmpdir(), 'designcanvas-npm-'));
  const packageSpec = `designcanvas-cli@${releaseVersion}`;
  try {
    const { stdout } = await promisify(execFile)('npm', [
      'exec', '--yes', '--ignore-scripts', '--prefer-offline', '--registry=https://registry.npmjs.org',
      `--package=${packageSpec}`, '--', 'designcanvas-cli', '__materialize-skill',
    ], { cwd, maxBuffer: 64 * 1024 });
    const root = JSON.parse(stdout);
    if (typeof root === 'string' && isAbsolute(root)) return root;
  } catch (error) {
    if (error.code === 'ENOENT') fail('DISTRIBUTION_NPM_REQUIRED', 'Install Node.js with npm and retry this Skill');
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }
  fail('DISTRIBUTION_NPM_RUNTIME', `Could not load ${packageSpec}. Check that this version is published and npmjs.org is reachable, then retry the Skill`);
}
try {
  const [major, minor] = process.versions.node.split('.').map(Number);
  if (major < 22 || major === 22 && minor < 12) fail('NODE_VERSION_UNSUPPORTED', 'DesignCanvas requires Node.js >=22.12; install a supported Node and retry this same loaded script');
  const args = process.argv.slice(2); const parsed = argumentsFor(args);
  const loadedRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
  let mode = 'installed'; let skillRoot = loadedRoot;
  // Source selection is explicit and restricted to this exact checkout layout.
  // An incomplete copied Skill can never search for source or a global CLI.
  const candidate = resolve(loadedRoot, '../..');
  const present = path => lstat(path).then(() => true, error => { if (error.code === 'ENOENT') return false; throw error; });
  const installedLayout = await present(join(loadedRoot, 'bundle.json')) || await present(join(loadedRoot, 'runtime'));
  if (!installedLayout && loadedRoot === join(candidate, 'skills/design') && await present(join(candidate, 'package.json'))) {
    const pkg = JSON.parse(await readFile(join(candidate, 'package.json'), 'utf8'));
    if (pkg.name === 'designcanvas' && pkg.private === true && Array.isArray(pkg.workspaces)) { mode = 'source'; skillRoot = candidate; }
  }
  if (!installedLayout && mode === 'installed' && await present(join(loadedRoot, 'scripts/npm-runtime'))) {
    await regular(loadedRoot, 'scripts/npm-runtime');
    skillRoot = await registrySkill();
  }
  const packageRelative = mode === 'source' ? 'packages/cli' : 'runtime/cli';
  const metadata = await regular(skillRoot, packageRelative + '/dist/runtime-identity.json');
  let identity;
  try { identity = JSON.parse(metadata.toString('utf8')); } catch { fail('DISTRIBUTION_ENTRY_MANIFEST', 'Runtime metadata is invalid; restore the complete Skill or run npm run build in this checkout'); }
  const helper = 'dist/bootstrap.mjs';
  const entry = identity?.files?.find(file => file.path === helper);
  if (metadata.toString('utf8') !== canonical(identity) + '\n' || identity.formatVersion !== 1 || identity.releaseVersion !== releaseVersion || !entry || !Number.isSafeInteger(entry.size) || !/^[a-f0-9]{64}$/.test(entry.sha256)) fail('DISTRIBUTION_ENTRY_MANIFEST', 'Runtime metadata is incomplete; restore the complete Skill or run npm run build in this checkout');
  const bytes = await regular(skillRoot, packageRelative + '/' + helper);
  if (bytes.length !== entry.size || createHash('sha256').update(bytes).digest('hex') !== entry.sha256) fail('DISTRIBUTION_ENTRY_INTEGRITY', 'Runtime helper failed integrity verification; restore the complete Skill or run npm run build in this checkout');
  const { prepareRuntime } = await import(pathToFileURL(join(skillRoot, packageRelative, helper)).href);
  const prepared = await prepareRuntime({ skillRoot, projectRoot: parsed.projectRoot, mode, command: parsed.command });
  if (parsed.command === 'prepare') {
    process.stdout.write(JSON.stringify({ schemaVersion: 1, ok: true, data: { prepared: true, mode, buildKind: prepared.manifest.buildKind, sourceRevision: prepared.manifest.sourceRevision, releaseVersion: prepared.manifest.releaseVersion, bundleDigest: prepared.manifest.bundleDigest, runtimeDigest: prepared.manifest.runtimeDigest } }) + '\n');
  } else {
    // Inherit all three streams. Large JSON is parsed only by the actual CLI.
    const child = spawn(process.execPath, [prepared.bin, ...args], { stdio: 'inherit', env: { ...process.env, DESIGNCANVAS_SKILL_ENTRY: '1' } });
    const forward = signal => { if (!child.killed) child.kill(signal); };
    const interrupt = () => forward('SIGINT'); const terminate = () => forward('SIGTERM');
    process.on('SIGINT', interrupt); process.on('SIGTERM', terminate);
    const result = await new Promise((done, reject) => { child.once('error', reject); child.once('exit', (code, signal) => done({ code, signal })); });
    process.off('SIGINT', interrupt); process.off('SIGTERM', terminate);
    process.exitCode = result.code ?? (result.signal === 'SIGINT' ? 130 : 143);
  }
} catch (error) {
  const code = typeof error?.code === 'string' ? error.code : 'DISTRIBUTION_ENTRY_FAILED';
  const messages = new Map([
    ['ENOENT', 'Required files are missing. Check the target project and restore the complete Skill or run npm run build in the source checkout.'],
    ['EACCES', 'Access denied. Check read access to the Skill and write access to the DesignCanvas cache and target project.'],
    ['EPERM', 'Operation denied. Check sandbox permissions for the Skill, DesignCanvas cache and target project.'],
    ['DISTRIBUTION_IO', 'Could not read or write preparation files. Check the Skill, cache and target project directories.'],
  ]);
  const message = messages.get(code) ?? (error instanceof Error ? error.message : 'Loaded Skill preparation failed');
  process.stdout.write(JSON.stringify({ schemaVersion: 1, ok: false, error: { code, message, retryable: error?.retryable === true } }) + '\n');
  process.stderr.write(code + ': ' + message + '\n'); process.exitCode = 1;
}
