import { z } from 'zod';
import { UuidSchema } from '@designcanvas/core';

export const CommandInput = z.object({ schemaVersion: z.literal(1) }).strict();
export const TaskInput = CommandInput.extend({ taskId: UuidSchema });
export const EmbeddedBrowser = z.enum(['codex', 'claude']);
export const BrowserPageId = z.string().regex(/^[a-zA-Z0-9_.:-]{1,160}$/);
export const OpenInput = TaskInput.extend({
  browser: z.union([z.literal('orca'), z.literal('system'), EmbeddedBrowser]).optional(),
  connectionId: UuidSchema.optional(),
  browserPageId: BrowserPageId.optional(),
}).refine(({ browser, connectionId, browserPageId }) =>
  (connectionId === undefined || browser === 'codex' || browser === 'claude') && (browserPageId === undefined || connectionId !== undefined),
'Browser connection metadata requires an embedded browser and connection ID');
export const CommentsRevisionInput = TaskInput.extend({ baseRevision: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER) });
export const RevisionInput = TaskInput.extend({ baseTaskRevision: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER) });
export const Name = z.string().min(1).refine(value => value.trim().length > 0, 'Name must not be blank');
