import { z } from 'zod';
import { UuidSchema } from '@designcanvas/core';

export const CommandInput = z.object({ schemaVersion: z.literal(1) }).strict();
export const TaskInput = CommandInput.extend({ taskId: UuidSchema });
export const CommentsRevisionInput = TaskInput.extend({ baseRevision: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER) });
export const RevisionInput = TaskInput.extend({ baseTaskRevision: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER) });
export const Name = z.string().min(1).refine(value => value.trim().length > 0, 'Name must not be blank');
