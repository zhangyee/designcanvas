import { constants } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { link, lstat, mkdir, open, readdir, readlink, realpath, rename, rmdir, symlink, unlink } from 'node:fs/promises';
import { dirname, isAbsolute, join, relative, resolve, win32 } from 'node:path';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';
import { DesignCanvasError, isFsError, openProject, withTaskLock } from '@designcanvas/core';
import type { ProjectContext } from '@designcanvas/core';
import { parseInput } from '../io.js';
import { CommandInput } from './schema.js';
import type { Command } from './index.js';
import { managedSkill } from '../packaged-assets.js';

const files = ['SKILL.md', 'references/brief-template.md', 'references/cli-contract.md', 'scripts/workflow.mjs'];
const marker = '.designcanvas-managed.json';
const receiptBase = z.object({ schemaVersion: z.literal(1), managedBy: z.literal('designcanvas-cli'), mode: z.enum(['installed', 'linked']), source: z.string(), files: z.array(z.string()).min(1) }).strict();
// The immutable journal is also the new tree's receipt, published there by hard link.
// Keeping the previous receipt outside backup makes its final unlink recoverable.
const receiptSchema = receiptBase.extend({ previous: receiptBase.nullable().optional() });
const journalSchema = receiptBase.extend({ previous: receiptBase.nullable() });
type Receipt = z.infer<typeof receiptSchema>;
const unsafe = () => new DesignCanvasError('UNSAFE_SKILL_PATH', 'Skill path is not an owned managed tree; preserve user files and customize AGENTS.md');
async function exists(path: string) { try { return await lstat(path); } catch (error) { if (isFsError(error, 'ENOENT')) return undefined; throw error; } }
function safeRelative(path: string): boolean { return /^[a-zA-Z0-9_.-]+(?:\/[a-zA-Z0-9_.-]+)*$/.test(path) && !path.split('/').some(part => part === '.' || part === '..') && path !== marker; }
async function directory(path: string) {
  try { await mkdir(path, { mode: 0o700 }); await syncDirectory(dirname(path)); } catch (error) { if (!isFsError(error, 'EEXIST')) throw error; }
  const stat = await lstat(path);
  if (!stat.isDirectory() || stat.isSymbolicLink()) throw unsafe();
}
async function safeRead(path: string) {
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  try { if (!(await file.stat()).isFile()) throw unsafe(); return await file.readFile('utf8'); } finally { await file.close(); }
}
async function writeSynced(path: string, contents: string) {
  const file = await open(path, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
  try { await file.writeFile(contents); await file.sync(); } finally { await file.close(); }
}
async function syncDirectory(path: string) { const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW); try { await file.sync(); } finally { await file.close(); } }

function validateReceipt(receipt: Receipt): Receipt {
  // A copied/forged marker cannot claim arbitrary user files as managed.
  // Future distributions must explicitly list supported old file sets here.
  if (!receipt.files.every(safeRelative) || [...receipt.files].sort().join('\n') !== [...files].sort().join('\n') || (receipt.mode === 'linked' && !isAbsolute(receipt.source)) || (receipt.mode === 'installed' && receipt.source !== '')) throw unsafe();
  if (receipt.previous) validateReceipt(receipt.previous);
  return receipt;
}
function base(receipt: Receipt) { const { previous: _previous, ...value } = receipt; return value; }
function sameReceipt(left: Receipt, right: Receipt) { return left.mode === right.mode && left.source === right.source && [...left.files].sort().join('\n') === [...right.files].sort().join('\n'); }

/** Validate every descendant before replacing/deleting; unknown files are never managed. */
async function owned(path: string, partial = false, expected?: Receipt): Promise<Receipt> {
  const stat = await lstat(path); if (!stat.isDirectory() || stat.isSymbolicLink()) throw unsafe();
  // Only an entirely empty tree may lack its in-tree receipt. No nonempty
  // unowned tree or corrupt receipt is reclassified using journal evidence.
  if (partial && expected && (await readdir(path)).length === 0) return expected;
  let receipt: Receipt;
  try { receipt = validateReceipt(receiptSchema.parse(JSON.parse(await safeRead(join(path, marker))))); } catch { throw unsafe(); }
  if (expected && !sameReceipt(receipt, expected)) throw unsafe();
  const found = new Set<string>();
  async function visit(folder: string, prefix = ''): Promise<void> {
    for (const name of await readdir(folder)) {
      const entry = prefix + name; const full = join(folder, name); const info = await lstat(full);
      if (entry === marker) { if (!info.isFile() || info.isSymbolicLink()) throw unsafe(); continue; }
      if (receipt.files.includes(entry)) {
        if (receipt.mode === 'linked') {
          if (!info.isSymbolicLink() || await readlink(full) !== join(receipt.source, entry)) throw unsafe();
        } else if (!info.isFile() || info.isSymbolicLink()) throw unsafe();
        found.add(entry);
      } else if (info.isDirectory() && !info.isSymbolicLink() && receipt.files.some(file => file.startsWith(`${entry}/`))) await visit(full, `${entry}/`);
      else throw unsafe();
    }
  }
  await visit(path);
  if (!partial && found.size !== receipt.files.length) throw unsafe();
  return receipt;
}

/** Receipt last, directories only when empty: crashes never orphan nonempty ownership. */
async function removeManaged(path: string, expected?: Receipt) {
  await owned(path, true, expected);
  for (const file of files) {
    try { await unlink(join(path, file)); } catch (error) { if (!isFsError(error, 'ENOENT')) throw error; }
  }
  for (const folder of ['references', 'scripts']) {
    if (await exists(join(path, folder))) { await syncDirectory(join(path, folder)); await rmdir(join(path, folder)); }
  }
  await syncDirectory(path);
  const remaining = await readdir(path);
  if (remaining.some(name => name !== marker)) throw unsafe();
  if (remaining.includes(marker)) await unlink(join(path, marker));
  await syncDirectory(path);
  await rmdir(path);
  await syncDirectory(dirname(path));
}

async function recover(parent: string) {
  const destination = join(parent, 'designcanvas'); const stage = join(parent, '.designcanvas-stage');
  const backup = join(parent, '.designcanvas-backup'); const journalPath = join(parent, '.designcanvas-journal');
  let journal: z.infer<typeof journalSchema> | undefined;
  if (await exists(journalPath)) {
    try { journal = journalSchema.parse(JSON.parse(await safeRead(journalPath))); validateReceipt(journal); } catch { throw unsafe(); }
  }
  if (await exists(backup)) {
    if (journal && !journal.previous) throw unsafe();
    if (!(await exists(destination))) {
      // Partial backups can never become the installed tree.
      await owned(backup, false, journal?.previous ?? undefined);
      await rename(backup, destination); await syncDirectory(parent);
    } else {
      // Partial cleanup is safe only behind a complete, validated new install.
      await owned(destination, false, journal);
      await removeManaged(backup, journal?.previous ?? undefined);
    }
  }
  if (await exists(stage)) {
    const stat = await lstat(stage); if (!stat.isDirectory() || stat.isSymbolicLink()) throw unsafe();
    // Also recover the prior implementation's crash immediately after mkdir.
    // rmdir cannot delete any file or nonempty user-owned directory.
    if ((await readdir(stage)).length === 0) { await rmdir(stage); await syncDirectory(parent); }
    else await removeManaged(stage, journal);
  }
  if (journal) { await unlink(journalPath); await syncDirectory(parent); }
}

async function bundledSource(): Promise<string> {
  return (await managedSkill()).path;
}
async function workspaceSource(): Promise<string> {
  // The bundled CLI's sibling workspace; deliberately unavailable in a normal npm install.
  for (const candidate of [fileURLToPath(new URL('../../skill/managed', import.meta.url)), fileURLToPath(new URL('../../../skill/managed', import.meta.url))]) {
    const pkg = join(candidate, '../package.json');
    try {
      if (JSON.parse(await safeRead(pkg)).name === '@designcanvas/skill') return await realpath(candidate);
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
    await recover(parent);
    const previous = await exists(destination);
    let previousReceipt: Receipt | undefined;
    if (previous) {
      previousReceipt = await owned(destination);
      if (action === 'install') return { destination, mode: previousReceipt.mode, changed: false };
    }
    const source = options.source ?? await bundledSource();
    const sourceStat = await lstat(source); if (!sourceStat.isDirectory() || sourceStat.isSymbolicLink()) throw unsafe();
    const contents = new Map<string, string>();
    // Validate/read all source bytes before touching the current install.
    for (const file of files) {
      let path = source;
      for (const part of file.split('/').slice(0, -1)) { path = join(path, part); const stat = await lstat(path); if (!stat.isDirectory() || stat.isSymbolicLink()) throw unsafe(); }
      contents.set(file, await safeRead(join(source, file)));
    }
    const receipt: Receipt = { schemaVersion: 1, managedBy: 'designcanvas-cli', mode: action === 'link' ? 'linked' : 'installed', source: action === 'link' ? await realpath(source) : '', files, previous: previousReceipt ? base(previousReceipt) : null };
    // A crash while writing this uniquely named file cannot corrupt or wedge
    // the fixed journal. Interrupted temp files are preserved, never guessed at.
    const journalTemporary = join(parent, `.designcanvas-journal-${randomUUID()}.tmp`);
    try {
      await writeSynced(journalTemporary, JSON.stringify(receipt));
      await rename(journalTemporary, journalPath); await syncDirectory(parent);
    } finally {
      if (await exists(journalTemporary)) await unlink(journalTemporary);
    }
    let staged = false; let moved = false;
    try {
      await mkdir(stage, { mode: 0o700 }); staged = true;
      await syncDirectory(parent);
      // Atomic hard-link publication means a crash cannot leave a torn receipt.
      await link(journalPath, join(stage, marker)); await syncDirectory(stage);
      for (const [file, contentsOfFile] of contents) {
        const path = join(stage, file); await mkdir(dirname(path), { recursive: true, mode: 0o700 });
        if (action === 'link') await symlink(join(receipt.source, file), path);
        else await writeSynced(path, contentsOfFile);
      }
      for (const folder of ['references', 'scripts', '']) await syncDirectory(join(stage, folder));
      if (previous) { await rename(destination, backup); moved = true; await syncDirectory(parent); }
      await options.beforeCommit?.();
      await rename(stage, destination); staged = false;
      await syncDirectory(parent);
      if (moved) { await removeManaged(backup, previousReceipt); moved = false; }
      await syncDirectory(parent);
      return { destination, mode: receipt.mode, changed: true };
    } catch (error) {
      if (moved && !(await exists(destination))) { await owned(backup, false, previousReceipt); await rename(backup, destination); await syncDirectory(parent); }
      throw error;
    } finally {
      if (staged) await removeManaged(stage, receipt);
      if (!(await exists(stage)) && !(await exists(backup))) { await unlink(journalPath); await syncDirectory(parent); }
    }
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
    const source = await workspaceSource(); const workspace = resolve(source, '../../..');
    let target: ProjectContext;
    try { target = openProject(targetProject, { runtimeRoot: project.runtimeRoot }); } catch { throw new DesignCanvasError('INVALID_PROJECT', 'External test project must exist'); }
    const inside = relative(workspace, target.root);
    if (!inside || (!inside.startsWith(`..${process.platform === 'win32' ? '\\' : '/'}`) && inside !== '..' && !isAbsolute(inside))) throw new DesignCanvasError('INVALID_INPUT', 'skill link requires an external test project outside the DesignCanvas workspace');
    const result = await manageSkill(target, 'link', { source }); await ensureClaudeSkillLink(target.root); return result;
  } },
};
