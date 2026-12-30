import { z } from 'zod';
import { UuidSchema } from './schema.js';
import { DesignCanvasError } from './errors.js';

// Coordinates are in the original artboard's pixels. Plans live only for the draft.
export const DrawingRegionsSchema = z.array(z.object({
  x: z.number().finite().nonnegative(),
  y: z.number().finite().nonnegative(),
  width: z.number().finite().positive(),
  height: z.number().finite().positive(),
  blocks: z.number().int().min(1).max(128).default(1),
}).strict()).min(1).max(128);

export type DrawingRegion = z.infer<typeof DrawingRegionsSchema>[number];

export function drawingCount(regions?: DrawingRegion[], expectedCount?: number) {
  if (!regions) return expectedCount;
  const count = regions.reduce((sum, region) => sum + region.blocks, 0);
  if (count > 128 || (expectedCount !== undefined && expectedCount !== count)) {
    throw new DesignCanvasError('INVALID_INPUT', 'Planned blocks must match expectedCount and total at most 128');
  }
  return count;
}

export const DrawingModeSchema = z.enum(['edit', 'redesign']);
export type DrawingMode = z.infer<typeof DrawingModeSchema>;

const target = z.object({ nodeId: UuidSchema }).strict();
export const DrawingEditSchema = z.union([
  target.extend({
    text: z.string().max(131072).optional(),
    style: z.record(z.string().regex(/^(?:--[\w-]+|[a-zA-Z-]+)$/), z.string().min(1).nullable()).optional(),
  }).refine(value => value.text !== undefined || Object.keys(value.style ?? {}).length > 0),
  target.extend({ html: z.string().min(1).max(131072) }),
  target.extend({ remove: z.literal(true) }),
]);
export type DrawingEdit = z.infer<typeof DrawingEditSchema>;

// Only sanitized markup and resolved CSS cross the preview boundary.
export type DrawingPart = string | { nodeId: string; html: string } | { nodeId: string; remove: true }
  | { nodeId: string; text?: string; css?: string };
