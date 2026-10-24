import { closeSync, constants, fchmodSync, fstatSync, lstatSync, openSync, realpathSync, statSync } from 'node:fs';
import { mkdir, open } from 'node:fs/promises';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { DesignCanvasError } from './errors.js';
import { Sha256Schema, UuidSchema } from './schema.js';
import type { ProjectContext } from './project.js';

export type Sha256 = string;
export interface TaskContext { readonly project: ProjectContext; readonly taskId: string; readonly root: string }
export function isFsError(error: unknown, code: string): boolean {
  return typeof error === 'object' && error !== null && 'code' in error && error.code === code;
}
export function validateTaskId(taskId: string): void {
  if (!UuidSchema.safeParse(taskId).success) throw new DesignCanvasError('INVALID_TASK_ID', 'Task ID must be a UUID');
}
export function validateObjectId(sha: string): void {
  if (!Sha256Schema.safeParse(sha).success) throw new DesignCanvasError('INVALID_OBJECT_ID', 'Object ID must be lowercase SHA-256 hex');
}

function permissionError(): DesignCanvasError {
  return new DesignCanvasError('PRIVATE_STORAGE_PERMISSIONS', 'Storage must be owned by the current account and secured with private permissions');
}
function requireOwnership(uid: number): void {
  if (process.getuid === undefined || uid !== process.getuid()) throw permissionError();
}
function secureDirectory(path: string): void {
  let descriptor: number;
  try { descriptor = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW); } catch (error) {
    if (isFsError(error, 'EACCES') || isFsError(error, 'EPERM')) throw permissionError();
    throw error;
  }
  try {
    const stats = fstatSync(descriptor);
    if (!stats.isDirectory()) throw new DesignCanvasError('UNSAFE_PATH', 'Data path must be a directory');
    requireOwnership(stats.uid);
    try { fchmodSync(descriptor, 0o700); } catch { throw permissionError(); }
    if ((fstatSync(descriptor).mode & 0o7777) !== 0o700) throw permissionError();
  } finally { closeSync(descriptor); }
}

/** Reject all data symlinks, including links whose destination happens to be inside the project. */
export function assertSafePath(project: ProjectContext, path: string): string {
  const root = realpathSync(project.root);
  if (root !== project.root || project.dataRoot !== join(root, '.designcanvas')) throw new DesignCanvasError('UNSAFE_PATH', 'Invalid project context');
  const target = resolve(path);
  const rel = relative(root, target);
  if (!rel || isAbsolute(rel) || rel === '..' || rel.startsWith(`..${sep}`)) throw new DesignCanvasError('UNSAFE_PATH', 'Data path must be inside the project');
  let current = root;
  for (const segment of rel.split(sep)) {
    current = join(current, segment);
    try {
      const stats = lstatSync(current);
      if (stats.isSymbolicLink()) throw new DesignCanvasError('UNSAFE_PATH', 'Data symlinks are not allowed');
      if (stats.isDirectory() && (current === project.dataRoot || current.startsWith(`${project.dataRoot}${sep}`)) && (stats.mode & 0o7777) !== 0o700) secureDirectory(current);
    } catch (error) {
      if (!isFsError(error, 'ENOENT')) throw error;
    }
  }
  return target;
}
export function taskDirectory(project: ProjectContext, taskId: string, trashed = false): string {
  validateTaskId(taskId);
  return assertSafePath(project, join(project.dataRoot, trashed ? 'trash' : 'tasks', taskId));
}
export function commentsPath(project: ProjectContext, taskId: string): string {
  return assertSafePath(project, join(taskDirectory(project, taskId), 'comments.json'));
}
export function openTask(project: ProjectContext, taskId: string): TaskContext {
  const root = taskDirectory(project, taskId);
  try {
    if (!statSync(root).isDirectory()) throw new DesignCanvasError('UNSAFE_PATH', 'Task path must be a directory');
  } catch (error) {
    if (isFsError(error, 'ENOENT')) throw new DesignCanvasError('TASK_NOT_FOUND', 'Task does not exist');
    throw error;
  }
  return { project, taskId, root };
}
export function taskObjectPath(task: TaskContext, sha: string): string {
  validateObjectId(sha);
  if (task.root !== taskDirectory(task.project, task.taskId)) throw new DesignCanvasError('UNSAFE_PATH', 'Invalid task context');
  return assertSafePath(task.project, join(task.root, 'objects', sha));
}
export async function privateDirectory(project: ProjectContext, path: string): Promise<void> {
  assertSafePath(project, path);
  await mkdir(path, { recursive: true, mode: 0o700 });
  assertSafePath(project, path);
}
export async function readPrivateFile(project: ProjectContext, path: string): Promise<Buffer> {
  assertSafePath(project, path);
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW).catch(error => {
    if (isFsError(error, 'EACCES') || isFsError(error, 'EPERM')) throw permissionError();
    throw error;
  });
  try {
    const stats = await file.stat();
    if (!stats.isFile()) throw new DesignCanvasError('UNSAFE_PATH', 'Data path must be a regular file');
    if ((stats.mode & 0o7777) !== 0o600) {
      requireOwnership(stats.uid);
      try { await file.chmod(0o600); } catch { throw permissionError(); }
      if (((await file.stat()).mode & 0o7777) !== 0o600) throw permissionError();
    }
    return await file.readFile();
  } finally { await file.close(); }
}
export async function syncDirectory(project: ProjectContext, path: string): Promise<void> {
  assertSafePath(project, path);
  const directory = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  try { await directory.sync(); } finally { await directory.close(); }
}
export async function syncParent(project: ProjectContext, path: string): Promise<void> { await syncDirectory(project, dirname(path)); }
