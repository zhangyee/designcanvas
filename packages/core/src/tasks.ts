import { randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { mkdir, open, readdir, rename, rm, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import { DesignCanvasError } from './errors.js';
import { assertSafePath, isFsError, openTask, privateDirectory, readPrivateFile, syncDirectory, syncParent, taskDirectory, validateTaskId } from './paths.js';
import type { ProjectContext } from './project.js';
import { parseWritableManifest } from './schema.js';
import type { TaskManifestV1 } from './schema.js';

const retentionMs = 30 * 24 * 60 * 60 * 1000;
function taskName(name: string): string {
  if (typeof name !== 'string' || !name.trim()) throw new DesignCanvasError('INVALID_TASK_NAME', 'Task name must not be empty');
  return name;
}
/** Lifecycle-only exclusion. Task 3 must integrate lifecycle calls with the common task transaction lock. */
async function lifecycle<T>(project: ProjectContext, action: () => Promise<T>): Promise<T> {
  const path = assertSafePath(project, join(project.dataRoot, '.lifecycle-lock'));
  try { await mkdir(path, { mode: 0o700 }); } catch (error) {
    if (isFsError(error, 'EEXIST')) throw new DesignCanvasError('LOCK_BUSY', 'Project lifecycle is busy', { retryable: true });
    throw error;
  }
  try { return await action(); } finally { await rm(path, { recursive: true }); }
}
async function writeJson(project: ProjectContext, path: string, value: unknown): Promise<void> {
  assertSafePath(project, path);
  const temporary = assertSafePath(project, `${path}.${randomUUID()}.tmp`);
  const file = await open(temporary, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
  try {
    await file.writeFile(`${JSON.stringify(value)}\n`);
    await file.sync();
    await file.close();
    assertSafePath(project, path);
    await rename(temporary, path);
    await syncParent(project, path);
  } finally {
    await file.close();
    await unlink(temporary).catch(error => { if (!isFsError(error, 'ENOENT')) throw error; });
  }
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
export async function createTask(project: ProjectContext, input: { name: string }): Promise<TaskManifestV1> {
  const name = taskName(input.name);
  return lifecycle(project, async () => {
    const taskId = randomUUID();
    const root = taskDirectory(project, taskId);
    await mkdir(root, { mode: 0o700 });
    try {
      for (const dir of ['objects', 'projections', 'exports']) await privateDirectory(project, join(root, dir));
      const manifest = parseWritableManifest({ schemaVersion: 1, taskId, taskRevision: 0, name, briefObject: null, nextVariantNumber: 1, variants: [], snapshots: [], updatedAt: new Date().toISOString() });
      await writeJson(project, join(root, 'task.json'), manifest);
      await syncParent(project, root);
      return manifest;
    } catch (error) { await rm(root, { recursive: true, force: true }); throw error; }
  });
}
export async function listTasks(project: ProjectContext): Promise<TaskManifestV1[]> {
  const root = assertSafePath(project, join(project.dataRoot, 'tasks'));
  const ids = await readdir(root);
  return Promise.all(ids.sort().map(id => readAt(project, id)));
}
export async function renameTask(project: ProjectContext, taskId: string, name: string, baseTaskRevision: number): Promise<TaskManifestV1> {
  taskName(name);
  validateTaskId(taskId);
  return lifecycle(project, async () => {
    const current = await readAt(project, taskId);
    if (current.taskRevision !== baseTaskRevision) throw new DesignCanvasError('REVISION_CONFLICT', 'Task revision changed', { retryable: true, details: { currentRevision: current.taskRevision } });
    const manifest = parseWritableManifest({ ...current, name, taskRevision: current.taskRevision + 1, updatedAt: new Date().toISOString() });
    await writeJson(project, join(openTask(project, taskId).root, 'task.json'), manifest);
    return manifest;
  });
}
function validTime(now: Date): number {
  const time = now.getTime();
  if (!Number.isFinite(time)) throw new DesignCanvasError('INVALID_TIME', 'A valid timestamp is required');
  return time;
}
export async function trashTask(project: ProjectContext, taskId: string, now = new Date()): Promise<void> {
  validTime(now);
  validateTaskId(taskId);
  await lifecycle(project, async () => {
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
  return lifecycle(project, async () => {
    const manifest = await readAt(project, taskId, true);
    const source = taskDirectory(project, taskId, true);
    const destination = taskDirectory(project, taskId);
    await ensureMissing(project, destination);
    await rename(source, destination);
    await unlink(assertSafePath(project, join(destination, 'trash.json')));
    await syncDirectory(project, destination);
    await syncDirectory(project, join(project.dataRoot, 'tasks'));
    await syncDirectory(project, join(project.dataRoot, 'trash'));
    return manifest;
  });
}
export async function purgeTrash(project: ProjectContext, now: Date, explicitTaskId?: string): Promise<string[]> {
  const time = validTime(now);
  if (explicitTaskId !== undefined) validateTaskId(explicitTaskId);
  return lifecycle(project, async () => {
    const trash = assertSafePath(project, join(project.dataRoot, 'trash'));
    const ids = explicitTaskId === undefined ? (await readdir(trash)).sort() : [explicitTaskId];
    const purged: string[] = [];
    for (const id of ids) {
      const root = taskDirectory(project, id, true);
      await readAt(project, id, true);
      const metadata: unknown = JSON.parse((await readPrivateFile(project, join(root, 'trash.json'))).toString());
      if (typeof metadata !== 'object' || metadata === null || !('schemaVersion' in metadata) || metadata.schemaVersion !== 1 || !('deletedAt' in metadata) || typeof metadata.deletedAt !== 'string' || !Number.isFinite(Date.parse(metadata.deletedAt))) throw new DesignCanvasError('INVALID_TRASH', 'Trash metadata is invalid');
      if (explicitTaskId !== undefined || time - Date.parse(metadata.deletedAt) >= retentionMs) {
        await rm(root, { recursive: true });
        purged.push(id);
      }
    }
    await syncDirectory(project, trash);
    return purged;
  });
}
