import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { DesignCanvasError } from './errors.js';
import { atomicWrite, jsonBytes } from './fsync.js';
import { withCommentsLock } from './lock.js';
import { getObject } from './object-store.js';
import { commentsPath, isFsError, openTask, readPrivateFile } from './paths.js';
import type { ProjectContext } from './project.js';
import { ArtboardDocumentV1Schema, CommentAnchorV1Schema, CommentSidecarV1Schema, UuidSchema } from './schema.js';
import type { CommentAnchorV1, CommentSidecarV1, CommentV1, TaskManifestV1 } from './schema.js';
import { readTask } from './tasks.js';

const baseRevision = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER);
const body = z.string().min(1).max(4096);
const resolvedBy = z.enum(['user', 'agent']);
const createInput = z.object({ baseRevision, anchor: CommentAnchorV1Schema, body }).strict();
const updateInput = z.object({ baseRevision, commentId: UuidSchema, body: body.optional(), status: z.enum(['open', 'resolved']).optional(), resolvedBy: resolvedBy.optional() }).strict();
const resolveInput = z.union([
  z.object({ baseRevision, commentIds: z.array(UuidSchema), resolvedBy: resolvedBy.optional() }).strict(),
  z.object({ baseRevision, all: z.literal(true), resolvedBy: resolvedBy.optional() }).strict(),
]);
const clearInput = z.object({ baseRevision }).strict();
const removeInput = z.object({ baseRevision, commentId: UuidSchema }).strict();
export type CreateCommentInput = z.infer<typeof createInput>;
export type UpdateCommentInput = z.infer<typeof updateInput>;
export type ResolveCommentsInput = z.infer<typeof resolveInput>;
export type ClearResolvedCommentsInput = z.infer<typeof clearInput>;
export type RemoveCommentInput = z.infer<typeof removeInput>;
export interface CommentsView { revision: number; comments: CommentV1[] }

// Never surface Zod/JSON parser diagnostics: these may contain private input.
function parseInput<T>(schema: z.ZodType<T>, input: unknown): T {
  const result = schema.safeParse(input);
  if (!result.success) throw new DesignCanvasError('INVALID_COMMENT_INPUT', 'Comment input is invalid');
  return result.data;
}
async function readSidecar(project: ProjectContext, taskId: string): Promise<CommentSidecarV1> {
  let bytes: Buffer;
  try { bytes = await readPrivateFile(project, commentsPath(project, taskId)); }
  catch (error) {
    if (isFsError(error, 'ENOENT')) return { schemaVersion: 1, taskId, revision: 0, comments: [] };
    throw error;
  }
  try {
    const parsed = CommentSidecarV1Schema.safeParse(JSON.parse(bytes.toString('utf8')));
    if (parsed.success && parsed.data.taskId === taskId) return parsed.data;
  } catch { /* Private parser diagnostics are deliberately discarded. */ }
  throw new DesignCanvasError('COMMENTS_CORRUPT', 'Comment sidecar is invalid');
}
export async function readComments(project: ProjectContext, taskId: string): Promise<CommentsView> {
  await readTask(project, taskId);
  const { revision, comments } = await readSidecar(project, taskId);
  return { revision, comments };
}
async function mutate<T>(project: ProjectContext, taskId: string, expected: number, change: (sidecar: CommentSidecarV1, manifest: TaskManifestV1) => Promise<{ changed: boolean; result: T }> | { changed: boolean; result: T }): Promise<{ revision: number; result: T }> {
  // Validate identity, containment and task existence before any lock/write.
  await readTask(project, taskId);
  return withCommentsLock(project, taskId, async () => {
    const manifest = await readTask(project, taskId);
    const sidecar = await readSidecar(project, taskId);
    if (sidecar.revision !== expected) throw new DesignCanvasError('COMMENTS_CONFLICT', 'Comments changed; read the current revision before retrying', { retryable: true, details: { currentRevision: sidecar.revision } });
    const { changed, result } = await change(sidecar, manifest);
    if (changed) {
      if (sidecar.revision === Number.MAX_SAFE_INTEGER) throw new DesignCanvasError('COMMENTS_REVISION_EXHAUSTED', 'Comment revision capacity reached');
      sidecar.revision++;
      await atomicWrite(project, commentsPath(project, taskId), jsonBytes(sidecar));
    }
    return { revision: sidecar.revision, result };
  });
}
async function validateAnchor(project: ProjectContext, taskId: string, manifest: TaskManifestV1, anchor: CommentAnchorV1): Promise<void> {
  const reference = manifest.variants.flatMap(variant => variant.artboards).find(board => board.id === anchor.artboardId);
  if (!reference) throw new DesignCanvasError('ARTBOARD_NOT_FOUND', 'Comment artboard does not exist');
  const board = ArtboardDocumentV1Schema.parse(JSON.parse(Buffer.from(await getObject(openTask(project, taskId), reference.object)).toString('utf8')));
  if (board.id !== anchor.artboardId || board.taskRevision > manifest.taskRevision) throw new DesignCanvasError('INVALID_ARTBOARD', 'Canonical artboard does not match the current manifest');
  if (anchor.nodeId !== undefined && !board.nodes.some(node => node.id === anchor.nodeId)) throw new DesignCanvasError('NODE_NOT_FOUND', 'Comment node does not exist');
  if (anchor.region && (anchor.region.x + anchor.region.width > board.width || anchor.region.y + anchor.region.height > board.height)) throw new DesignCanvasError('INVALID_COMMENT_INPUT', 'Comment region is outside its artboard');
}
function findComment(sidecar: CommentSidecarV1, id: string): CommentV1 {
  const comment = sidecar.comments.find(comment => comment.id === id);
  if (!comment) throw new DesignCanvasError('COMMENT_NOT_FOUND', 'Comment does not exist');
  return comment;
}
function transition(comment: CommentV1, status: CommentV1['status'], actor: 'user' | 'agent', now: string): boolean {
  if (comment.status === status) return false;
  comment.status = status;
  comment.updatedAt = now;
  if (status === 'resolved') { comment.resolvedAt = now; comment.resolvedBy = actor; }
  else { delete comment.resolvedAt; delete comment.resolvedBy; }
  return true;
}
export async function createComment(project: ProjectContext, taskId: string, input: CreateCommentInput): Promise<{ revision: number; comment: CommentV1 }> {
  const parsed = parseInput(createInput, input);
  const { revision, result: comment } = await mutate(project, taskId, parsed.baseRevision, async (sidecar, manifest) => {
    await validateAnchor(project, taskId, manifest, parsed.anchor);
    const now = new Date().toISOString();
    const comment: CommentV1 = { id: randomUUID(), anchor: parsed.anchor, body: parsed.body, status: 'open', createdAt: now, updatedAt: now };
    sidecar.comments.push(comment);
    return { changed: true, result: comment };
  });
  return { revision, comment };
}
export async function updateComment(project: ProjectContext, taskId: string, input: UpdateCommentInput): Promise<{ revision: number; comment: CommentV1 }> {
  const parsed = parseInput(updateInput, input);
  const { revision, result: comment } = await mutate(project, taskId, parsed.baseRevision, sidecar => {
    const comment = findComment(sidecar, parsed.commentId);
    const now = new Date().toISOString();
    let changed = parsed.status === undefined ? false : transition(comment, parsed.status, parsed.resolvedBy ?? 'user', now);
    if (parsed.body !== undefined && parsed.body !== comment.body) { comment.body = parsed.body; comment.updatedAt = now; changed = true; }
    return { changed, result: comment };
  });
  return { revision, comment };
}
export async function resolveComments(project: ProjectContext, taskId: string, input: ResolveCommentsInput): Promise<CommentsView> {
  const parsed = parseInput(resolveInput, input);
  const { revision, result: comments } = await mutate(project, taskId, parsed.baseRevision, sidecar => {
    const comments = 'all' in parsed ? sidecar.comments : [...new Set(parsed.commentIds)].map(id => findComment(sidecar, id));
    const now = new Date().toISOString();
    let changed = false;
    for (const comment of comments) if (transition(comment, 'resolved', parsed.resolvedBy ?? 'agent', now)) changed = true;
    return { changed, result: comments };
  });
  return { revision, comments };
}
export async function clearResolvedComments(project: ProjectContext, taskId: string, input: ClearResolvedCommentsInput): Promise<CommentsView> {
  const parsed = parseInput(clearInput, input);
  const { revision, result: comments } = await mutate(project, taskId, parsed.baseRevision, sidecar => {
    const comments = sidecar.comments.filter(comment => comment.status === 'open');
    const changed = comments.length !== sidecar.comments.length;
    sidecar.comments = comments;
    return { changed, result: comments };
  });
  return { revision, comments };
}
export async function removeComment(project: ProjectContext, taskId: string, input: RemoveCommentInput): Promise<{ revision: number }> {
  const parsed = parseInput(removeInput, input);
  const { revision } = await mutate(project, taskId, parsed.baseRevision, sidecar => {
    findComment(sidecar, parsed.commentId);
    sidecar.comments = sidecar.comments.filter(comment => comment.id !== parsed.commentId);
    return { changed: true, result: undefined };
  });
  return { revision };
}
export function commentStaleness(sidecar: Pick<CommentsView, 'comments'>, current: { taskRevision: number; artboards: Map<string, { artboardRevision: number; nodeIds: Set<string> }> }): Map<string, boolean> {
  return new Map(sidecar.comments.map(comment => {
    const anchor = comment.anchor;
    const board = current.artboards.get(anchor.artboardId);
    return [comment.id, !board || anchor.baseTaskRevision !== current.taskRevision || anchor.baseArtboardRevision !== board.artboardRevision || (anchor.nodeId !== undefined && !board.nodeIds.has(anchor.nodeId))];
  }));
}
