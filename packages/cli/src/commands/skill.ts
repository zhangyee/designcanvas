import { constants } from 'node:fs';
import { lstat, mkdir, open, readdir, readlink, realpath, rename, rm, symlink } from 'node:fs/promises';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';
import { DesignCanvasError, isFsError, openProject, withTaskLock } from '@designcanvas/core';
import type { ProjectContext } from '@designcanvas/core';
import { parseInput } from '../io.js';
import { CommandInput } from './schema.js';
import type { Command } from './index.js';

const files = ['SKILL.md', 'references/brief-template.md', 'references/cli-contract.md', 'scripts/workflow.mjs'];
const marker = '.designcanvas-managed.json';
const receiptSchema = z.object({ schemaVersion: z.literal(1), managedBy: z.literal('designcanvas-cli'), mode: z.enum(['installed', 'linked']), source: z.string(), files: z.array(z.string()).min(1) }).strict();
type Receipt = z.infer<typeof receiptSchema>;
const unsafe = () => new DesignCanvasError('UNSAFE_SKILL_PATH', 'Skill path is not an owned managed tree; preserve user files and customize AGENTS.md');
async function exists(path: string) { try { return await lstat(path); } catch (error) { if (isFsError(error, 'ENOENT')) return undefined; throw error; } }
function safeRelative(path: string): boolean { return /^[a-zA-Z0-9_.-]+(?:\/[a-zA-Z0-9_.-]+)*$/.test(path) && !path.split('/').some(part => part === '.' || part === '..') && path !== marker; }
async function directory(path: string) {
  try { await mkdir(path, { mode: 0o700 }); } catch (error) { if (!isFsError(error, 'EEXIST')) throw error; }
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

/** Validate every descendant before replacing/deleting; unknown files are never managed. */
async function owned(path: string, partial = false): Promise<Receipt> {
  const stat = await lstat(path); if (!stat.isDirectory() || stat.isSymbolicLink()) throw unsafe();
  let receipt: Receipt;
  try { receipt = receiptSchema.parse(JSON.parse(await safeRead(join(path, marker)))); } catch { throw unsafe(); }
  // A copied/forged marker cannot claim arbitrary user files as managed.
  // Future distributions must explicitly list supported old file sets here.
  if (!receipt.files.every(safeRelative) || [...receipt.files].sort().join('\n') !== [...files].sort().join('\n') || (receipt.mode === 'linked' && !isAbsolute(receipt.source)) || (receipt.mode === 'installed' && receipt.source !== '')) throw unsafe();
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

async function bundledSource(): Promise<string> {
  const bundled = fileURLToPath(new URL('./managed', import.meta.url));
  return await exists(bundled) ? bundled : fileURLToPath(new URL('../../../skill/managed', import.meta.url));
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

export type SkillAction = 'install' | 'upgrade' | 'link' | 'unlink';
/** Hooks expose failure boundaries to tests; they are not CLI input or environment controls. */
export async function manageSkill(project: ProjectContext, action: SkillAction, options: { source?: string; beforeCommit?: () => Promise<void> } = {}) {
  return withTaskLock(project, 'dc000000-0000-4000-8000-000000000011', async () => {
    const agents = join(project.root, '.agents'); await directory(agents);
    const parent = join(agents, 'skills'); await directory(parent);
    const destination = join(parent, 'designcanvas');
    const stage = join(parent, '.designcanvas-stage'); const backup = join(parent, '.designcanvas-backup');
    // Recover a killed writer: an old complete tree wins until the new tree is published.
    if (await exists(backup)) {
      await owned(backup);
      if (!(await exists(destination))) await rename(backup, destination);
      else { await owned(destination); await rm(backup, { recursive: true }); }
    }
    if (await exists(stage)) { await owned(stage, true); await rm(stage, { recursive: true }); }
    const previous = await exists(destination);
    if (previous) {
      await owned(destination);
      if (action === 'install') return { destination, mode: (await owned(destination)).mode, changed: false };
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
    const receipt: Receipt = { schemaVersion: 1, managedBy: 'designcanvas-cli', mode: action === 'link' ? 'linked' : 'installed', source: action === 'link' ? await realpath(source) : '', files };
    let staged = false; let moved = false;
    try {
      await mkdir(stage, { mode: 0o700 }); staged = true;
      await writeSynced(join(stage, marker), JSON.stringify(receipt));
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
      if (moved) { await owned(backup); await rm(backup, { recursive: true }); moved = false; }
      await syncDirectory(parent);
      return { destination, mode: receipt.mode, changed: true };
    } catch (error) {
      if (moved && !(await exists(destination))) await rename(backup, destination);
      throw error;
    } finally {
      if (staged) { await owned(stage, true); await rm(stage, { recursive: true }); }
    }
  });
}

const lifecycle = (action: Exclude<SkillAction, 'link'>): Command => ({ async execute(project, input) { parseInput(CommandInput, input); return manageSkill(project, action); } });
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
    return manageSkill(target, 'link', { source });
  } },
};
