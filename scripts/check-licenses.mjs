import { closeSync, constants, existsSync, fstatSync, openSync, readFileSync, readSync, readdirSync, realpathSync, statSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const compatible = new Set(['MIT', 'ISC', 'Zlib', 'BSD-2-Clause', 'BSD-3-Clause', '0BSD', 'Apache-2.0', 'CC0-1.0', 'Unlicense', 'GPL-3.0-only', 'GPL-3.0-or-later', 'LGPL-2.1-only', 'LGPL-2.1-or-later', 'LGPL-3.0-only', 'LGPL-3.0-or-later']);
function fail(message) { throw new Error(message); }
function read(path) { return JSON.parse(readFileSync(path, 'utf8')); }
function inside(root, path) { const r = relative(root, path); return !isAbsolute(r) && r !== '..' && !r.startsWith('..' + sep); }
function fileHash(root, path) {
  if (!inside(root, realpathSync(path))) fail('License evidence escapes the installed project');
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW); const hash = createHash('sha256');
  try { if (!fstatSync(fd).isFile()) fail('License evidence must be a regular file'); const buffer = Buffer.alloc(1024 * 1024); let count; while ((count = readSync(fd, buffer))) hash.update(buffer.subarray(0, count)); return hash.digest('hex'); }
  finally { closeSync(fd); }
}
function validLicense(expression) {
  if (typeof expression !== 'string' || !expression.trim()) return false;
  // Conservative SPDX grammar: every identifier must be explicitly compatible.
  // No LicenseRef, legacy object/array licenses, or unreviewed WITH exceptions.
  const tokens = expression.match(/[A-Za-z0-9.-]+|[()]/g);
  if (!tokens || tokens.join('') !== expression.replace(/\s/g, '')) return false;
  let index = 0;
  const term = () => { if (tokens[index] === '(') { index++; if (!sequence() || tokens[index++] !== ')') return false; return true; } return compatible.has(tokens[index++]); };
  const sequence = () => { if (!term()) return false; while (tokens[index] === 'AND' || tokens[index] === 'OR') { index++; if (!term()) return false; } return true; };
  return sequence() && index === tokens.length;
}

/** Installed runtime graph + lockfile identity + actual bundle contributors.
 * Explicit locations replace generated inventories; omission reads all three.
 * This is entirely local; it never queries npm or evaluates dependency code. */
export function auditRuntime(root = projectRoot, { bundleLocations } = {}) {
  root = realpathSync(root); const manifest = read(join(root, 'package.json')); const lock = read(join(root, 'package-lock.json'));
  if (lock.lockfileVersion !== 3 || !lock.packages) fail('A v3 npm lockfile is required');
  if (!validLicense(manifest.license) || !existsSync(join(root, 'LICENSE'))) fail('Project license metadata is missing or incompatible');
  const records = new Map(); const visited = new Set();
  const location = directory => relative(root, directory).split(sep).join('/');
  const visit = directory => {
    directory = realpathSync(directory); if (!inside(root, directory)) fail('Runtime dependency escapes the installed project');
    if (visited.has(directory)) return; visited.add(directory);
    const value = read(join(directory, 'package.json')); const key = location(directory); const locked = lock.packages[key];
    if (!locked || locked.link || !value.name || !value.version || locked.version !== value.version) fail('Installed dependency identity differs from lockfile: ' + (value.name ?? key));
    if (!validLicense(value.license) || (locked.license !== undefined && locked.license !== value.license)) fail('Missing, unknown or GPL-incompatible license: ' + value.name);
    // Own workspaces share the repository GPL license, copied once to the
    // package root. Generated CLI/LICENSE must not change the audit closure.
    const notices = key.startsWith('packages/') ? [] : readdirSync(directory).filter(name => /^(?:licen[cs]e|copying|notice|copyright)(?:[._-]|$)/i.test(name) && statSync(join(directory, name)).isFile()).sort();
    records.set(key, { name: value.name, version: value.version, license: value.license, location: key, redistributed: false, notices: notices.map(name => key + '/' + name) });
    for (const dependency of Object.keys({ ...value.dependencies, ...value.optionalDependencies }).sort()) {
      let ancestor = directory; let found;
      while (inside(root, ancestor)) { const candidate = join(ancestor, 'node_modules', dependency); if (existsSync(join(candidate, 'package.json'))) { found = candidate; break; } if (ancestor === root) break; ancestor = dirname(ancestor); }
      if (!found) fail('Missing installed runtime dependency: ' + dependency); visit(found);
    }
  };
  if (!Array.isArray(manifest.workspaces) || manifest.workspaces.some(pattern => pattern !== 'packages/*')) fail('Unsupported workspace topology');
  for (const name of readdirSync(join(root, 'packages')).sort()) { const directory = join(root, 'packages', name); if (existsSync(join(directory, 'package.json'))) visit(directory); }
  const locations = new Set(bundleLocations);
  if (bundleLocations === undefined) for (const bundle of ['packages/cli/dist/runtime-modules.json', 'packages/cli/dist/bootstrap-runtime-modules.json', 'packages/studio/dist/runtime-modules.json']) {
    if (!existsSync(join(root, bundle))) continue; const value = read(join(root, bundle));
    if (value.schemaVersion !== 1 || !Array.isArray(value.packageLocations)) fail('Invalid bundle dependency inventory');
    for (const key of value.packageLocations) locations.add(key);
  }
  for (const key of [...locations].sort()) { if (typeof key !== 'string' || !key || key.includes('..') || isAbsolute(key)) fail('Unsafe bundle dependency inventory'); visit(join(root, key)); }
  let pins;
  for (const record of records.values()) {
    record.redistributed = locations.has(record.location);
    if (!record.redistributed || !record.location.startsWith('node_modules/') || record.notices.length) continue;
    if (!pins) {
      const path = join(root, 'scripts/license-notice-evidence.json'); if (!existsSync(path)) fail('Bundled dependency has no distributable license notice: ' + record.name);
      pins = read(path);
      if (pins.schemaVersion !== 1 || pins.notice !== 'THIRD_PARTY_NOTICES' || !/^[a-f0-9]{64}$/.test(pins.noticeSha256 ?? '') || !Array.isArray(pins.packages) || fileHash(root, join(root, pins.notice)) !== pins.noticeSha256) fail('Pinned distributor license notice is missing or changed');
    }
    const pin = pins.packages.find(item => item.name === record.name);
    if (!pin || pin.version !== record.version || pin.license !== record.license || !Array.isArray(pin.additionalLicenses) || pin.additionalLicenses.some(license => !validLicense(license)) || typeof pin.evidence?.file !== 'string' || !/^dist\/[A-Za-z0-9_.-]+\.js$/.test(pin.evidence.file) || !/^[a-f0-9]{64}$/.test(pin.evidence.sha256 ?? '') || fileHash(root, join(root, record.location, pin.evidence.file)) !== pin.evidence.sha256) fail('Pinned bundled license source/version evidence differs: ' + record.name);
    record.notices = [pins.notice]; record.additionalLicenses = pin.additionalLicenses;
  }
  return { schemaVersion: 1, ok: true, projectLicense: manifest.license, packages: [...records.values()].sort((a, b) => a.name.localeCompare(b.name, 'en') || a.version.localeCompare(b.version, 'en') || a.location.localeCompare(b.location, 'en')) };
}

export function runtimeInventoryPlugin(root = projectRoot, fileName = 'runtime-modules.json') {
  root = realpathSync(root);
  return { name: 'runtime-license-inventory', generateBundle(_options, bundle) {
    const locations = new Set(); const owners = new Map();
    const ownerOf = directory => {
      const searched = [];
      while (inside(root, directory) && directory !== root) {
        if (owners.has(directory)) { directory = owners.get(directory); break; }
        searched.push(directory);
        const path = join(directory, 'package.json'); if (existsSync(path)) { const owner = read(path); if (owner.name && owner.version) break; } directory = dirname(directory);
      }
      if (directory === root) fail('Bundled module has no runtime package owner');
      for (const path of searched) owners.set(path, directory);
      return directory;
    };
    for (const chunk of Object.values(bundle)) if (chunk.type === 'chunk') for (const id of Object.keys(chunk.modules)) {
      if (id.startsWith('\0')) continue;
      const directory = realpathSync(dirname(id.split('?')[0]));
      if (!isAbsolute(directory) || !inside(root, directory)) fail('Unowned bundled module');
      locations.add(relative(root, realpathSync(ownerOf(directory))).split(sep).join('/'));
    }
    auditRuntime(root, { bundleLocations: [...locations] });
    this.emitFile({ type: 'asset', fileName, source: JSON.stringify({ schemaVersion: 1, packageLocations: [...locations].sort() }) + '\n' });
  } };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const args = process.argv.slice(2); let root = projectRoot;
    for (let index = 0; index < args.length; index++) { if (args[index] === '--json') continue; if (args[index] === '--root' && args[index + 1]) root = resolve(args[++index]); else fail('Unknown license audit option'); }
    process.stdout.write(JSON.stringify(auditRuntime(root)) + '\n');
  } catch (error) { process.stdout.write(JSON.stringify({ schemaVersion: 1, ok: false, error: { code: 'LICENSE_AUDIT_FAILED', message: error instanceof Error ? error.message : 'Runtime license audit failed' } }) + '\n'); process.exitCode = 1; }
}
