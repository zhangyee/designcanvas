import { constants } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { link, lstat, mkdir, open, readdir, readlink, realpath, rmdir, symlink, unlink } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, relative, resolve, win32 } from 'node:path';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';
import { DesignCanvasError, isFsError, openProject, withTaskLock } from '@designcanvas/core';
import type { ProjectContext } from '@designcanvas/core';
import { parseInput } from '../io.js';
import { CommandInput } from './schema.js';
import type { Command } from './index.js';
import { materializeLocalSkill } from '../bootstrap.js';
import { bundleDigest, canonicalJSON, executableSkillPath, releaseVersion, sha256, safePath, templatePaths, validateManifest, type DistributionManifestV1 } from '../distribution/manifest.js';
import { verifySkill, verifySkillVersion } from '../distribution/skill-bundle.js';
import { openOwnedEntryMover } from '../export/secure-publisher.js';
import { regularRead } from '../distribution/runtime-cache.js';

const files = ['SKILL.md', 'references/brief-template.md', 'references/cli-contract.md', 'scripts/workflow.mjs'];
const marker = '.designcanvas-managed.json';
const receiptBase = z.object({ schemaVersion: z.literal(1), managedBy: z.literal('designcanvas-cli'), mode: z.enum(['installed', 'linked']), source: z.string(), files: z.array(z.string()).min(1), manifest: z.unknown().optional(), bundleSha256: z.string().regex(/^[a-f0-9]{64}$/).optional() }).strict();
// The immutable journal is also the new tree's receipt, published there by hard link.
// Keeping the previous receipt outside backup makes its final unlink recoverable.
const receiptSchema = receiptBase.extend({ previous: receiptBase.nullable().optional() });
const journalSchema = receiptBase.extend({ previous: receiptBase.nullable() });
type Receipt = z.infer<typeof receiptSchema>;
const unsafe = () => new DesignCanvasError('UNSAFE_SKILL_PATH', 'Skill ownership or original bytes cannot be proven; customized, unknown and external trees were preserved. Choose a separate destination or move the existing tree explicitly');
async function exists(path: string) { try { return await lstat(path); } catch (error) { if (isFsError(error, 'ENOENT')) return undefined; throw error; } }
function safeRelative(path: string): boolean { return safePath(path) && path !== marker; }
async function directory(path: string) {
  try { await mkdir(path, { mode: 0o700 }); await syncDirectory(dirname(path)); } catch (error) { if (!isFsError(error, 'EEXIST')) throw error; }
  const stat = await lstat(path);
  if (!stat.isDirectory() || stat.isSymbolicLink()) throw unsafe();
}
async function safeRead(path: string) {
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  try { if (!(await file.stat()).isFile()) throw unsafe(); return await file.readFile('utf8'); } finally { await file.close(); }
}
async function writeSynced(path: string, contents: string | Uint8Array, mode = 0o600) {
  const file = await open(path, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, mode);
  try { await file.writeFile(contents); await file.sync(); } finally { await file.close(); }
}
async function syncDirectory(path: string) { const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW); try { await file.sync(); } finally { await file.close(); } }

// Known unmodified four-file distribution, captured before the portable entry update.
const legacyHashes: Record<string, string> = {
  'SKILL.md': 'a928690a611bf3bea0b81a4761ba83c8d8698b5d1900282141695e97cfb651ed',
  'references/brief-template.md': '846527714df325f841959acb168846549cc1cb0bb67b7d63e0303f23267e2df2',
  'references/cli-contract.md': '9020349f070a862d37aa653a44c580ec55d1eaf6e2545a4be925bcc1e5d4a0eb',
  'scripts/workflow.mjs': '1125a634b4eaa0bbb20c04ef70437432a9c6335befc9428cf5cbc804aa5c3bdd',
};
function receiptPath(path: string) {
  const name = basename(path);
  if (!['designcanvas', '.designcanvas-stage', '.designcanvas-backup'].includes(name)) throw unsafe();
  return join(dirname(path), name === 'designcanvas' ? '.designcanvas-receipt' : name + '-receipt');
}
function fullManifest(receipt: Receipt) {
  const manifest = receipt.manifest;
  if (manifest === undefined) return undefined;
  const version = manifest && typeof manifest === 'object' && 'releaseVersion' in manifest && manifest.releaseVersion === '0.2.0'
    ? '0.2.0' : releaseVersion;
  return validateManifest(manifest, 'skill', version);
}
function validateReceipt(receipt: Receipt): Receipt {
  const manifest = fullManifest(receipt);
  const expected = manifest ? ['bundle.json', ...manifest.files.map(file => file.path)] : receipt.mode === 'linked' && receipt.files.length === templatePaths.length ? templatePaths : files;
  if (!receipt.files.every(safeRelative) || [...receipt.files].sort().join('\n') !== [...expected].sort().join('\n') || (receipt.mode === 'linked' && (!isAbsolute(receipt.source) || manifest)) || (receipt.mode === 'installed' && receipt.source !== '') || Boolean(manifest) !== Boolean(receipt.bundleSha256)) throw unsafe();
  if (manifest && bundleDigest({ sourceRevision: manifest.sourceRevision, buildKind: manifest.buildKind }, manifest.runtimeDigest, manifest.files, manifest.releaseVersion) !== manifest.bundleDigest) throw unsafe();
  if (receipt.previous) validateReceipt(receipt.previous);
  return receipt;
}
function base(receipt: Receipt) { const { previous: _previous, ...value } = receipt; return value; }
function sameReceipt(left: Receipt, right: Receipt) { return canonicalJSON(base(left)) === canonicalJSON(base(right)); }

/** All paths and present bytes are validated before replacement or cleanup. */
async function owned(path: string, partial = false, expected?: Receipt): Promise<Receipt> {
  const stat = await lstat(path); if (!stat.isDirectory() || stat.isSymbolicLink()) throw unsafe();
  let receipt: Receipt; let hasReceipt = false;
  try {
    const external = await exists(receiptPath(path));
    const internal = await exists(join(path, marker)); hasReceipt = Boolean(external || internal);
    if (external) receipt = validateReceipt(receiptSchema.parse(JSON.parse(await safeRead(receiptPath(path)))));
    else if (internal) receipt = validateReceipt(receiptSchema.parse(JSON.parse(await safeRead(join(path, marker)))));
    else if (expected) receipt = validateReceipt(expected);
    else throw unsafe();
    if (external && internal || fullManifest(receipt) && internal) throw unsafe();
  } catch { throw unsafe(); }
  if (expected && !sameReceipt(receipt, expected)) throw unsafe();
  const manifest = fullManifest(receipt); const found = new Set<string>();
  async function visit(folder: string, prefix = ''): Promise<void> {
    for (const name of await readdir(folder)) {
      const entry = prefix + name; const full = join(folder, name); const info = await lstat(full);
      if (entry === marker && !manifest) { if (!info.isFile() || info.isSymbolicLink()) throw unsafe(); continue; }
      if (receipt.files.includes(entry)) {
        if (receipt.mode === 'linked') {
          if (!info.isSymbolicLink() || await readlink(full) !== join(receipt.source, entry)) throw unsafe();
        } else {
          if (!info.isFile() || info.isSymbolicLink() || info.nlink !== 1) throw unsafe();
          const bytes = await regularRead(path, entry);
          const pinned = manifest?.files.find(file => file.path === entry);
          const hash = entry === 'bundle.json' ? receipt.bundleSha256 : pinned?.sha256 ?? legacyHashes[entry];
          if (!hash || sha256(bytes) !== hash || pinned && pinned.size !== bytes.length) throw unsafe();
        }
        found.add(entry);
      } else if (info.isDirectory() && !info.isSymbolicLink() && receipt.files.some(file => file.startsWith(`${entry}/`))) await visit(full, `${entry}/`);
      else throw unsafe();
    }
  }
  await visit(path);
  if (partial && !hasReceipt && found.size !== receipt.files.length) throw unsafe();
  if (!partial && found.size !== receipt.files.length) throw unsafe();
  if (!partial && manifest) {
    try { if (canonicalJSON(await verifySkillVersion(path, manifest.releaseVersion, true)) !== canonicalJSON(manifest)) throw unsafe(); } catch { throw unsafe(); }
  }
  return receipt;
}
type Mover = Awaited<ReturnType<typeof openOwnedEntryMover>>;
const identity = (stat: { dev: number; ino: number }) => `${stat.dev}:${stat.ino}`;
async function moveTree(mover: Mover, from: string, to: string, expected?: Receipt) {
  const stat = await lstat(from); await owned(from, false, expected);
  try { await mover.move(basename(from), basename(to), identity(stat), true); } catch { throw unsafe(); }
}
async function moveReceipt(mover: Mover, from: string, to: string, expected: Receipt) {
  const stat = await lstat(from);
  if (!stat.isFile() || stat.isSymbolicLink() || !sameReceipt(validateReceipt(receiptSchema.parse(JSON.parse(await safeRead(from)))), expected)) throw unsafe();
  try { await mover.move(basename(from), basename(to), identity(stat), false); } catch { throw unsafe(); }
}
async function publishReceipt(mover: Mover, path: string, receipt: Receipt) {
  const target = receiptPath(path);
  // A valid present receipt needs no rewrite. Unknown bytes are never replaced.
  if (await exists(target)) {
    try { if (sameReceipt(validateReceipt(receiptSchema.parse(JSON.parse(await safeRead(target)))), receipt)) return; } catch { /* Preserve malformed receipts. */ }
    throw unsafe();
  }
  const temporary = target + '-' + randomUUID() + '.tmp';
  await writeSynced(temporary, JSON.stringify(receipt));
  await moveReceipt(mover, temporary, target, receipt);
}
/** Receipt last; remove only proven, unchanged finite entries and empty directories. */
async function removeManaged(path: string, expected?: Receipt) {
  const receipt = await owned(path, true, expected);
  for (const file of receipt.files) { try { await unlink(join(path, file)); } catch (error) { if (!isFsError(error, 'ENOENT')) throw error; } }
  const directories = new Set<string>();
  for (const file of receipt.files) { let folder = dirname(file); while (folder !== '.') { directories.add(folder); folder = dirname(folder); } }
  for (const folder of [...directories].sort((a, b) => b.length - a.length)) if (await exists(join(path, folder))) { await syncDirectory(join(path, folder)); await rmdir(join(path, folder)); }
  await syncDirectory(path);
  const remaining = await readdir(path); if (remaining.some(name => name !== marker)) throw unsafe();
  if (remaining.includes(marker)) await unlink(join(path, marker));
  await syncDirectory(path); await rmdir(path);
  if (await exists(receiptPath(path))) await unlink(receiptPath(path));
  await syncDirectory(dirname(path));
}

async function recover(parent: string, mover: Mover) {
  const destination = join(parent, 'designcanvas'); const stage = join(parent, '.designcanvas-stage');
  const backup = join(parent, '.designcanvas-backup'); const journalPath = join(parent, '.designcanvas-journal');
  let journal: z.infer<typeof journalSchema> | undefined;
  if (await exists(journalPath)) {
    try { journal = journalSchema.parse(JSON.parse(await safeRead(journalPath))); validateReceipt(journal); } catch { throw unsafe(); }
  }
  if (!(await exists(destination)) && await exists(receiptPath(destination)) && !journal && !(await exists(backup))) throw unsafe();
  if (journal && await exists(destination)) {
    try { await owned(destination, false, journal); }
    catch { if (!journal.previous) throw unsafe(); await owned(destination, false, journal.previous); }
  }
  // A crash/refusal may occur after the old directory moved but before its
  // separate receipt. The retained receipt proves the complete restored tree.
  if (!(await exists(backup)) && await exists(receiptPath(backup)) && await exists(destination) && !(await exists(receiptPath(destination)))) {
    let restored: Receipt;
    try { restored = validateReceipt(receiptSchema.parse(JSON.parse(await safeRead(receiptPath(backup))))); } catch { throw unsafe(); }
    await owned(destination, false, restored);
    await moveReceipt(mover, receiptPath(backup), receiptPath(destination), restored);
  }
  if (await exists(backup)) {
    if (journal && !journal.previous) throw unsafe();
    if (!(await exists(destination))) {
      const old = await owned(backup, false, journal?.previous ?? undefined);
      await moveTree(mover, backup, destination, old);
      if (await exists(receiptPath(backup))) await moveReceipt(mover, receiptPath(backup), receiptPath(destination), old);
      else if (fullManifest(old)) await publishReceipt(mover, destination, old);
      await syncDirectory(parent);
    } else {
      await owned(destination, false, journal);
      if (journal && !(await exists(join(destination, marker)))) await publishReceipt(mover, destination, journal);
      await removeManaged(backup, journal?.previous ?? undefined);
    }
  }
  if (await exists(destination) && journal && !(await exists(stage))) {
    // New tree may be published before the separate receipt rename.
    try { await owned(destination, false, journal); if (!(await exists(join(destination, marker)))) await publishReceipt(mover, destination, journal); }
    catch { if (!journal.previous) throw unsafe(); await owned(destination, false, journal.previous); }
  }
  if (await exists(stage)) {
    const stat = await lstat(stage); if (!stat.isDirectory() || stat.isSymbolicLink()) throw unsafe();
    if ((await readdir(stage)).length === 0) {
      if (await exists(receiptPath(stage))) {
        if (!journal) throw unsafe();
        await removeManaged(stage, journal);
      } else { await rmdir(stage); await syncDirectory(parent); }
    } else await removeManaged(stage, journal);
  }
  for (const residue of [receiptPath(stage), receiptPath(backup)]) {
    if (await exists(residue)) { if (!journal) throw unsafe(); const receipt = validateReceipt(receiptSchema.parse(JSON.parse(await safeRead(residue)))); if (!sameReceipt(receipt, journal) && (!journal.previous || !sameReceipt(receipt, journal.previous))) throw unsafe(); await unlink(residue); }
  }
  if (journal) { await unlink(journalPath); await syncDirectory(parent); }
}

async function workspaceSource(): Promise<string> {
  // Source and bundled development entries resolve the same canonical Skill.
  // A normal npm installation does not contain this private workspace metadata.
  for (const candidate of [fileURLToPath(new URL('../../../skills/design', import.meta.url)), fileURLToPath(new URL('../../../../skills/design', import.meta.url))]) {
    const workspace = resolve(candidate, '../..');
    try {
      const pkg = JSON.parse(await safeRead(join(workspace, 'package.json')));
      const owner = JSON.parse(await safeRead(join(workspace, 'packages/cli/package.json')));
      if (pkg.name === 'designcanvas' && pkg.private === true && Array.isArray(pkg.workspaces) && owner.name === 'designcanvas-cli') return await realpath(candidate);
    } catch { /* Try the source-tree location. */ }
  }
  throw new DesignCanvasError('SKILL_WORKSPACE_REQUIRED', 'skill link requires the DesignCanvas development workspace');
}

async function existingDirectory(path: string) {
  const stat = await lstat(path);
  if (!stat.isDirectory() || stat.isSymbolicLink()) throw unsafe();
}
export async function validateManagedSkill(projectRoot: string): Promise<void> {
  for (const path of ['.agents', '.agents/skills']) await existingDirectory(join(projectRoot, path));
  await owned(join(projectRoot, '.agents/skills/designcanvas'));
}
const claudeTarget = '../../.agents/skills/designcanvas';
const claudeLinkFailed = () => new DesignCanvasError('SKILL_CLAUDE_LINK_FAILED', 'Canonical skill is preserved; repair the Claude skill alias without replacing user files');
function correctClaudeTarget(projectRoot: string, target: string): boolean {
  if (target === claudeTarget) return true;
  // Windows junction readlink returns an absolute, sometimes namespaced path.
  const normalize = (path: string) => win32.normalize(path.replace(/^\\\\\?\\/, '')).toLowerCase();
  return process.platform === 'win32' && win32.isAbsolute(target) && normalize(target) === normalize(join(projectRoot, '.agents/skills/designcanvas'));
}
export async function inspectClaudeSkillLink(projectRoot: string): Promise<'linked' | 'missing'> {
  await validateManagedSkill(projectRoot);
  for (const path of ['.claude', '.claude/skills']) {
    if (!(await exists(join(projectRoot, path)))) return 'missing';
    await existingDirectory(join(projectRoot, path));
  }
  const path = join(projectRoot, '.claude/skills/designcanvas'); const stat = await exists(path);
  if (!stat) return 'missing';
  if (!stat.isSymbolicLink() || !correctClaudeTarget(projectRoot, await readlink(path))) throw claudeLinkFailed();
  return 'linked';
}
export async function ensureClaudeSkillLink(projectRoot: string): Promise<'linked' | 'unchanged'> {
  try {
    await validateManagedSkill(projectRoot);
    await directory(join(projectRoot, '.claude')); await directory(join(projectRoot, '.claude/skills'));
    if (await inspectClaudeSkillLink(projectRoot) === 'linked') return 'unchanged';
    const path = join(projectRoot, '.claude/skills/designcanvas');
    try { await symlink(claudeTarget, path, 'dir'); }
    catch (error) {
      if (isFsError(error, 'EEXIST') && await inspectClaudeSkillLink(projectRoot) === 'linked') return 'unchanged';
      if (process.platform !== 'win32') throw error;
      await symlink(join(projectRoot, '.agents/skills/designcanvas'), path, 'junction');
    }
    await syncDirectory(dirname(path));
    return 'linked';
  } catch { throw claudeLinkFailed(); }
}

export type SkillAction = 'install' | 'upgrade' | 'link' | 'unlink';
/** Hooks expose failure boundaries to tests; they are not CLI input or environment controls. */
export async function manageSkill(project: ProjectContext, action: SkillAction, options: { source?: string; beforeCommit?: () => Promise<void> } = {}) {
  return withTaskLock(project, 'dc000000-0000-4000-8000-000000000011', async () => {
    const agents = join(project.root, '.agents'); await directory(agents);
    const parent = join(agents, 'skills'); await directory(parent);
    const destination = join(parent, 'designcanvas');
    const stage = join(parent, '.designcanvas-stage'); const backup = join(parent, '.designcanvas-backup');
    const journalPath = join(parent, '.designcanvas-journal');
    const mover = await openOwnedEntryMover(parent);
    try {
      await recover(parent, mover);
      const previous = await exists(destination);
      let previousReceipt: Receipt | undefined;
      if (previous) {
        previousReceipt = await owned(destination);
        if (action === 'install' && fullManifest(previousReceipt)) return { destination, mode: previousReceipt.mode, changed: false };
      }
      let source: string; let selectedFiles: string[]; let manifest: DistributionManifestV1 | undefined;
      if (action === 'link') { source = options.source ?? await workspaceSource(); selectedFiles = templatePaths; }
      else { const materialized = options.source ? { root: options.source, manifest: await verifySkill(options.source) } : await materializeLocalSkill(); source = materialized.root; manifest = materialized.manifest; selectedFiles = ['bundle.json', ...manifest.files.map(file => file.path)]; }
      const sourceStat = await lstat(source); if (!sourceStat.isDirectory() || sourceStat.isSymbolicLink()) throw unsafe();
      const contents = new Map<string, Buffer>();
      for (const file of selectedFiles) contents.set(file, await regularRead(source, file));
      const receipt: Receipt = { schemaVersion: 1, managedBy: 'designcanvas-cli', mode: action === 'link' ? 'linked' : 'installed', source: action === 'link' ? await realpath(source) : '', files: selectedFiles, ...(manifest ? { manifest, bundleSha256: sha256(contents.get('bundle.json')!) } : {}), previous: previousReceipt ? base(previousReceipt) : null };
      validateReceipt(receipt);
      // A crash while writing this uniquely named file cannot corrupt or wedge
      // the fixed journal. Interrupted temp files are preserved, never guessed at.
      const journalTemporary = join(parent, `.designcanvas-journal-${randomUUID()}.tmp`);
      await writeSynced(journalTemporary, JSON.stringify(receipt));
      await moveReceipt(mover, journalTemporary, journalPath, receipt); await syncDirectory(parent);
      let staged = false; let moved = false; let published = false; let receiptCommitted = false; let preserve = false;
      try {
        await mkdir(stage, { mode: 0o700 }); staged = true;
        await syncDirectory(parent);
        // Atomic hard-link publication means a crash cannot leave a torn receipt.
        await link(journalPath, receiptPath(stage)); await syncDirectory(parent);
        for (const [file, contentsOfFile] of contents) {
          const path = join(stage, file); await mkdir(dirname(path), { recursive: true, mode: 0o700 });
          if (action === 'link') await symlink(join(receipt.source, file), path);
          else await writeSynced(path, contentsOfFile, executableSkillPath(file) ? 0o700 : 0o600);
        }
        const folders = new Set(['', ...selectedFiles.flatMap(file => { const result: string[] = []; let folder = dirname(file); while (folder !== '.') { result.push(folder); folder = dirname(folder); } return result; })]);
        for (const folder of [...folders].sort((a, b) => b.length - a.length)) await syncDirectory(join(stage, folder));
        await owned(stage, false, receipt);
        if (previous) { await moveTree(mover, destination, backup, previousReceipt); moved = true; if (await exists(receiptPath(destination))) await moveReceipt(mover, receiptPath(destination), receiptPath(backup), previousReceipt!); await syncDirectory(parent); }
        await options.beforeCommit?.();
        await moveTree(mover, stage, destination, receipt); staged = false; published = true;
        await moveReceipt(mover, receiptPath(stage), receiptPath(destination), receipt);
        await syncDirectory(parent); receiptCommitted = true;
        if (moved) { await removeManaged(backup, previousReceipt); moved = false; }
        await syncDirectory(parent);
        return { destination, mode: receipt.mode, changed: true };
      } catch (error) {
        preserve = error instanceof DesignCanvasError && error.code === 'UNSAFE_SKILL_PATH';
        if (!preserve && moved && !(await exists(destination))) { await owned(backup, false, previousReceipt); await moveTree(mover, backup, destination, previousReceipt); if (await exists(receiptPath(backup))) await moveReceipt(mover, receiptPath(backup), receiptPath(destination), previousReceipt!); await syncDirectory(parent); }
        throw error;
      } finally {
        if (staged && !preserve) await removeManaged(stage, receipt);
        if (!preserve && (!published || receiptCommitted) && !(await exists(stage)) && !(await exists(backup))) { await unlink(journalPath); await syncDirectory(parent); }
      }
    } finally { await mover.close(); }
  });
}

const lifecycle = (action: Exclude<SkillAction, 'link'>): Command => ({ async execute(project, input) {
  parseInput(CommandInput, input); const result = await manageSkill(project, action); await ensureClaudeSkillLink(project.root); return result;
} });
export const skillCommands: Record<string, Command> = {
  'skill install': lifecycle('install'),
  'skill upgrade': lifecycle('upgrade'),
  'skill unlink': lifecycle('unlink'),
  'skill link': { async execute(project, input) {
    const { targetProject } = parseInput(CommandInput.extend({ targetProject: z.string().min(1) }), input);
    if (!isAbsolute(targetProject) || targetProject.split(/[\\/]/).includes('..')) throw new DesignCanvasError('INVALID_INPUT', 'targetProject must be an explicit absolute external project without traversal');
    const source = await workspaceSource(); const workspace = resolve(source, '../..');
    let target: ProjectContext;
    try { target = openProject(targetProject, { runtimeRoot: project.runtimeRoot }); } catch { throw new DesignCanvasError('INVALID_PROJECT', 'External test project must exist'); }
    const inside = relative(workspace, target.root);
    if (!inside || (!inside.startsWith(`..${process.platform === 'win32' ? '\\' : '/'}`) && inside !== '..' && !isAbsolute(inside))) throw new DesignCanvasError('INVALID_INPUT', 'skill link requires an external test project outside the DesignCanvas workspace');
    const result = await manageSkill(target, 'link', { source }); await ensureClaudeSkillLink(target.root); return result;
  } },
};
