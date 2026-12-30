import { join } from 'node:path';
import { z } from 'zod';
import { DesignCanvasError } from './errors.js';
import { assertSafePath, isFsError, openTask, readPrivateFile } from './paths.js';
import type { ProjectContext } from './project.js';
import { CommentAnchorV1Schema, UuidSchema } from './schema.js';

const note = z.string().max(4096).optional();
const choice = z.object({ commentId: UuidSchema, note }).strict();
const taskInput = z.object({ schemaVersion: z.literal(1), taskId: UuidSchema }).strict();
const delivery = z.discriminatedUnion('status', [
  z.object({ status: z.literal('prepared') }).strict(),
  z.object({ status: z.literal('submitting') }).strict(),
  z.object({ status: z.literal('rejected') }).strict(),
  z.object({ status: z.literal('unknown') }).strict(),
  z.object({ status: z.literal('queued'), queueId: z.string().min(1).max(256) }).strict(),
  z.object({ status: z.literal('started'), turnId: z.string().min(1).max(256) }).strict(),
]);
const legacyRequest = taskInput.extend({
  requestId: UuidSchema,
  expectedCommentRevision: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
  items: z.array(choice).min(1).max(100).refine(items => new Set(items.map(item => item.commentId)).size === items.length),
  note,
  mode: z.enum(['copy', 'send']),
});
export const FeedbackBatchInput = taskInput.extend({ batchId: UuidSchema });
const feedbackBatch = z.object({
  request: legacyRequest,
  createdAt: z.string().datetime(),
  threadId: UuidSchema.optional(),
  items: z.array(choice.extend({ body: z.string().min(1).max(4096), anchor: CommentAnchorV1Schema })).min(1).max(100),
  delivery,
}).strict();
type FeedbackBatch = z.infer<typeof feedbackBatch>;

function batchPath(project: ProjectContext, taskId: string, batchId: string) {
  if (!UuidSchema.safeParse(batchId).success) throw new DesignCanvasError('INVALID_INPUT', 'Invalid feedback batch ID');
  return assertSafePath(project, join(openTask(project, taskId).root, 'feedback', `${batchId}.json`));
}
async function readBatch(project: ProjectContext, taskId: string, batchId: string): Promise<FeedbackBatch | undefined> {
  let bytes: Buffer;
  try { bytes = await readPrivateFile(project, batchPath(project, taskId, batchId)); }
  catch (error) { if (isFsError(error, 'ENOENT')) return; throw error; }
  try {
    const parsed = feedbackBatch.safeParse(JSON.parse(bytes.toString('utf8')));
    if (parsed.success && parsed.data.request.taskId === taskId && parsed.data.request.requestId === batchId) return parsed.data;
  } catch {}
  throw new DesignCanvasError('FEEDBACK_CORRUPT', 'The saved feedback batch is invalid');
}
export async function requireFeedbackBatch(project: ProjectContext, taskId: string, batchId: string) {
  const batch = await readBatch(project, taskId, batchId);
  if (!batch) throw new DesignCanvasError('FEEDBACK_NOT_FOUND', 'This feedback batch does not exist');
  return batch;
}
