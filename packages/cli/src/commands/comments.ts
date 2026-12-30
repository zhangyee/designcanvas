import { z } from 'zod';
import { CommentAnchorV1Schema, DesignCanvasError, UuidSchema, clearResolvedComments, createComment, readCommentList, removeComment, resolveComments, updateComment } from '@designcanvas/core';
import { parseInput } from '../io.js';
import { CommentsRevisionInput, TaskInput } from './schema.js';
import type { Command } from './index.js';

const body = z.string().min(1).max(4096);
const resolvedBy = z.enum(['user', 'agent']).optional();
// Strict-schema diagnostics can quote unrecognized keys supplied by a caller.
function parse<S extends z.ZodTypeAny>(schema: S, input: unknown): z.output<S> {
  try { return parseInput(schema, input); }
  catch (error) {
    if (error instanceof DesignCanvasError && error.code === 'INVALID_INPUT') throw new DesignCanvasError('INVALID_INPUT', 'Input does not match the comment command schema');
    throw error;
  }
}
export const commentsCommands: Record<string, Command> = {
  'comments list': { async execute(project, input) {
    const { taskId } = parse(TaskInput, input);
    return readCommentList(project, taskId);
  } },
  'comments create': { async execute(project, input) {
    const { schemaVersion: _, taskId, ...value } = parse(CommentsRevisionInput.extend({ anchor: CommentAnchorV1Schema, body }), input);
    return createComment(project, taskId, value);
  } },
  'comments update': { async execute(project, input) {
    const { schemaVersion: _, taskId, ...value } = parse(CommentsRevisionInput.extend({ commentId: UuidSchema, body: body.optional(), status: z.enum(['open', 'resolved']).optional(), resolvedBy }), input);
    return updateComment(project, taskId, value);
  } },
  'comments remove': { async execute(project, input) {
    const { schemaVersion: _, taskId, ...value } = parse(CommentsRevisionInput.extend({ commentId: UuidSchema }), input);
    return removeComment(project, taskId, value);
  } },
  'comments resolve': { async execute(project, input) {
    const { schemaVersion: _, taskId, ...value } = parse(z.union([CommentsRevisionInput.extend({ commentIds: z.array(UuidSchema), resolvedBy }), CommentsRevisionInput.extend({ all: z.literal(true), resolvedBy })]), input);
    return resolveComments(project, taskId, value);
  } },
  'comments clear': { async execute(project, input) {
    const { schemaVersion: _, taskId, ...value } = parse(CommentsRevisionInput, input);
    return clearResolvedComments(project, taskId, value);
  } },
};

/** Only the CLI presentation boundary redacts; Studio receives full comments. */
export function presentComments(command: string, data: unknown, json: boolean): unknown {
  if (!command.startsWith('comments ') || (command === 'comments list' && json) || !data || typeof data !== 'object') return data;
  const withoutBody = (comment: unknown) => {
    if (!comment || typeof comment !== 'object') return comment;
    const { body: _, ...metadata } = comment as Record<string, unknown>;
    return metadata;
  };
  const result = { ...data } as Record<string, unknown>;
  if ('comment' in result) result.comment = withoutBody(result.comment);
  if (Array.isArray(result.comments)) result.comments = result.comments.map(withoutBody);
  return result;
}
