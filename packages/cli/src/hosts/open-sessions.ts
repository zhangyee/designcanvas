import { randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { open, rename, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import { z } from 'zod';
import { DesignCanvasError, isFsError, UuidSchema, withTaskLock } from '@designcanvas/core';
import type { ProjectContext } from '@designcanvas/core';
import { BrowserPageId, EmbeddedBrowser } from '../commands/schema.js';
const sessionFields = z.object({ taskId: UuidSchema, port: z.number().int().min(1).max(65535), openedAt: z.string().datetime() });
// Records from earlier versions describe Orca tabs, without a browser field.
const sessionSchema = z.union([
  sessionFields.extend({ browserPageId: z.string().min(1) }).strict(),
  sessionFields.extend({ browser: z.literal('system'), browserPageId: z.never().optional() }).strict(),
  sessionFields.extend({ browser: EmbeddedBrowser, browserPageId: BrowserPageId.optional() }).strict(),
]);
export type OpenSession = z.infer<typeof sessionSchema>;
// Separate from runtime lifecycle and all canonical task locks.
const sessionLock = '00000000-0000-4000-8000-000000000001';
const pathFor = (project: ProjectContext) => join(project.runtimeRoot, project.projectHash, 'open-sessions.json');
const unsafe = () => new DesignCanvasError('UNSAFE_RUNTIME', 'Open session records must be private regular files');
async function read(project: ProjectContext): Promise<OpenSession[]> {
  let file;
  try { file = await open(pathFor(project), constants.O_RDONLY | constants.O_NOFOLLOW); }
  catch (error) { if (isFsError(error, 'ENOENT')) return []; throw unsafe(); }
  try {
    const stat = await file.stat();
    if (!stat.isFile() || stat.uid !== process.getuid?.() || (stat.mode & 0o7777) !== 0o600) throw unsafe();
    const parsed = z.array(sessionSchema).safeParse(JSON.parse(await file.readFile('utf8')));
    if (!parsed.success) throw unsafe();
    return parsed.data;
  } catch { throw unsafe(); } finally { await file.close(); }
}
async function store(project: ProjectContext, sessions: OpenSession[]): Promise<void> {
  const path = pathFor(project); const temporary = `${path}.${randomUUID()}.tmp`;
  try {
    const file = await open(temporary, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
    try { await file.writeFile(JSON.stringify(sessions)); await file.sync(); } finally { await file.close(); }
    await rename(temporary, path);
    const directory = await open(join(project.runtimeRoot, project.projectHash), constants.O_RDONLY | constants.O_NOFOLLOW);
    try { await directory.sync(); } finally { await directory.close(); }
  } finally { await unlink(temporary).catch(error => { if (!isFsError(error, 'ENOENT')) throw error; }); }
}
export async function readOpenSessions(project: ProjectContext): Promise<OpenSession[]> {
  return withTaskLock(project, sessionLock, () => read(project));
}
export async function writeOpenSession(project: ProjectContext, session: OpenSession): Promise<void> {
  const parsed = sessionSchema.safeParse(session); if (!parsed.success) throw unsafe();
  await withTaskLock(project, sessionLock, async () => {
    const browser = 'browser' in parsed.data ? parsed.data.browser : 'orca';
    const retainedPort = parsed.data.port;
    const sessions = (await read(project)).filter(item => {
      if (item.port !== retainedPort) return false;
      if (('browser' in item ? item.browser : 'orca') !== browser) return true;
      return item.taskId !== session.taskId && (session.browserPageId === undefined || item.browserPageId !== session.browserPageId);
    });
    sessions.push(parsed.data); await store(project, sessions);
  });
}
export async function pruneOpenSessions(project: ProjectContext, port: number | null): Promise<OpenSession[]> {
  return withTaskLock(project, sessionLock, async () => {
    const all = await read(project); const retained = all.filter(item => item.port === port);
    if (all.length !== retained.length) await store(project, retained);
    return retained;
  });
}
export async function takeOpenSessions(project: ProjectContext): Promise<OpenSession[]> {
  return withTaskLock(project, sessionLock, async () => {
    const sessions = await read(project);
    await unlink(pathFor(project)).catch(error => { if (!isFsError(error, 'ENOENT')) throw error; });
    return sessions;
  });
}
export async function clearOpenSessions(project: ProjectContext): Promise<void> { await takeOpenSessions(project); }
