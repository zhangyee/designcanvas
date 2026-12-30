import { randomUUID } from 'node:crypto';
import { mkdir, readdir, rename, rm, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import { DesignCanvasError } from './errors.js';
import { assertSafePath, isFsError, openTask, privateDirectory, readPrivateFile, syncDirectory, syncParent, taskDirectory, validateTaskId } from './paths.js';
import type { ProjectContext } from './project.js';
import { parseWritableManifest, parseTaskReadView } from './schema.js';
import type { TaskManifestV1, TaskReadView } from './schema.js';
import { UuidSchema } from './schema.js';
import { withTaskLock } from './lock.js';
import { atomicWrite, jsonBytes } from './fsync.js';
import { applyTransaction } from './transactions.js';
import { resolveDesignVersions } from './design-versions.js';

const retentionMs = 30 * 24 * 60 * 60 * 1000;
function taskName(name: string): string {
  if (typeof name !== 'string' || !name.trim()) throw new DesignCanvasError('INVALID_TASK_NAME', 'Task name must not be empty');
  return name;
}
async function writeJson(project: ProjectContext, path: string, value: unknown): Promise<void> {
  await atomicWrite(project, path, jsonBytes(value));
}
async function readAt(project: ProjectContext, taskId: string, trashed = false): Promise<TaskManifestV1> {
  const path = join(taskDirectory(project, taskId, trashed), 'task.json');
  let bytes: Buffer;
  try { bytes = await readPrivateFile(project, path); } catch (error) {
    if (isFsError(error, 'ENOENT')) throw new DesignCanvasError('TASK_NOT_FOUND', 'Task does not exist');
    throw error;
  }
  const manifest = parseWritableManifest(JSON.parse(bytes.toString()));
  if (manifest.taskId !== taskId) throw new DesignCanvasError('INVALID_TASK', 'Task manifest identity does not match its directory');
  return manifest;
}
export async function readTask(project: ProjectContext, taskId: string): Promise<TaskManifestV1> { return readAt(project, taskId); }
export async function readTaskView(project: ProjectContext, taskId: string, versionDetails: 'none' | 'current' | 'history' = 'history'): Promise<TaskReadView> {
  let bytes: Buffer;
  try { bytes = await readPrivateFile(project, join(taskDirectory(project, taskId), 'task.json')); }
  catch (error) { if (isFsError(error, 'ENOENT')) throw new DesignCanvasError('TASK_NOT_FOUND', 'Task does not exist'); throw error; }
  const view = parseTaskReadView(JSON.parse(bytes.toString()));
  if (view.taskId !== taskId) throw new DesignCanvasError('INVALID_TASK', 'Task manifest identity does not match its directory');
  const { designVersionBaseId: _base, briefTarget: _briefTarget, ...presentation } = view;
  if (view.readOnly || versionDetails === 'none') return presentation;
  return { ...presentation, ...await resolveDesignVersions(openTask(project, taskId), view, view.snapshots, versionDetails === 'history') };
}
export async function createTask(project: ProjectContext, input: { name: string }): Promise<TaskManifestV1> {
  const name = taskName(input.name);
  const taskId = randomUUID();
  return withTaskLock(project, taskId, async () => {
    const root = assertSafePath(project, join(project.dataRoot, 'tasks', `.create-${taskId}`));
    await mkdir(root, { mode: 0o700 });
    try {
      for (const dir of ['objects', 'projections', 'exports']) await privateDirectory(project, join(root, dir));
      const manifest = parseWritableManifest({ schemaVersion: 1, taskId, taskRevision: 0, name, briefObject: null, nextVariantNumber: 1, variants: [], snapshots: [], updatedAt: new Date().toISOString() });
      await writeJson(project, join(root, 'task.json'), manifest);
      await rename(root, taskDirectory(project, taskId));
      await syncParent(project, root);
      return manifest;
    } catch (error) { await rm(root, { recursive: true, force: true }); throw error; }
  });
}
export async function listTasks(project: ProjectContext): Promise<TaskReadView[]> {
  const root = assertSafePath(project, join(project.dataRoot, 'tasks'));
  const ids = (await readdir(root)).filter(id => UuidSchema.safeParse(id).success);
  return Promise.all(ids.sort().map(id => readTaskView(project, id, 'current')));
}
export async function renameTask(project: ProjectContext, taskId: string, name: string, baseTaskRevision: number): Promise<TaskManifestV1> {
  taskName(name);
  validateTaskId(taskId);
  let committed: TaskManifestV1 | undefined;
  await applyTransaction(project, { schemaVersion: 1, taskId, baseTaskRevision, operations: [{ type: 'task.rename', name }] }, { captureCommittedManifest: manifest => { committed = manifest; } });
  return committed!;
}
function validTime(now: Date): number {
  const time = now.getTime();
  if (!Number.isFinite(time)) throw new DesignCanvasError('INVALID_TIME', 'A valid timestamp is required');
  return time;
}
export async function trashTask(project: ProjectContext, taskId: string, now = new Date()): Promise<void> {
  validTime(now);
  validateTaskId(taskId);
  await withTaskLock(project, taskId, async () => {
    await readAt(project, taskId);
    const source = taskDirectory(project, taskId);
    const destination = taskDirectory(project, taskId, true);
    await ensureMissing(project, destination);
    await writeJson(project, join(source, 'trash.json'), { schemaVersion: 1, deletedAt: now.toISOString() });
    await rename(source, destination);
    await syncDirectory(project, join(project.dataRoot, 'tasks'));
    await syncDirectory(project, join(project.dataRoot, 'trash'));
  });
}
async function ensureMissing(project: ProjectContext, path: string): Promise<void> {
  assertSafePath(project, path);
  try { await readdir(path); } catch (error) { if (isFsError(error, 'ENOENT')) return; throw error; }
  throw new DesignCanvasError('TASK_ALREADY_EXISTS', 'Task destination already exists');
}
export async function restoreTask(project: ProjectContext, taskId: string): Promise<TaskManifestV1> {
  validateTaskId(taskId);
  return withTaskLock(project, taskId, async () => {
    const manifest = await readAt(project, taskId, true);
    const source = taskDirectory(project, taskId, true);
    const destination = taskDirectory(project, taskId);
    await ensureMissing(project, destination);
    await rename(source, destination);
    // A leftover trash marker is harmless in the active namespace after a crash.
    await unlink(assertSafePath(project, join(destination, 'trash.json'))).catch(error => { if (!isFsError(error, 'ENOENT')) throw error; });
    await syncDirectory(project, destination);
    await syncDirectory(project, join(project.dataRoot, 'tasks'));
    await syncDirectory(project, join(project.dataRoot, 'trash'));
    return manifest;
  });
}
export async function purgeTrash(project: ProjectContext, now: Date, explicitTaskId?: string): Promise<string[]> {
  const time = validTime(now);
  if (explicitTaskId !== undefined) validateTaskId(explicitTaskId);
  const trash = assertSafePath(project, join(project.dataRoot, 'trash'));
  const ids = explicitTaskId === undefined ? (await readdir(trash)).sort() : [explicitTaskId];
  const purged: string[] = [];
  for (const id of ids) {
    await withTaskLock(project, id, async () => {
      const root = taskDirectory(project, id, true);
      await readAt(project, id, true);
      const metadata: unknown = JSON.parse((await readPrivateFile(project, join(root, 'trash.json'))).toString());
      if (typeof metadata !== 'object' || metadata === null || !('schemaVersion' in metadata) || metadata.schemaVersion !== 1 || !('deletedAt' in metadata) || typeof metadata.deletedAt !== 'string' || !Number.isFinite(Date.parse(metadata.deletedAt))) throw new DesignCanvasError('INVALID_TRASH', 'Trash metadata is invalid');
      if (explicitTaskId !== undefined || time - Date.parse(metadata.deletedAt) >= retentionMs) {
        await rm(root, { recursive: true });
        purged.push(id);
      }
    });
  }
  await syncDirectory(project, trash);
  return purged;
}
