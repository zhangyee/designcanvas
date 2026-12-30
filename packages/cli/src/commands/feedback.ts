import { DesignCanvasError, FeedbackBatchInput, requireFeedbackBatch } from '@designcanvas/core';
import type { Command } from './index.js';

export const feedbackCommands: Record<string, Command> = {
  'feedback show': { async execute(project, input) {
    const parsed = FeedbackBatchInput.safeParse(input);
    if (!parsed.success) throw new DesignCanvasError('INVALID_INPUT', 'Feedback show requires a task ID and batch ID');
    const { taskId, batchId } = parsed.data;
    const { request, createdAt, items, delivery } = await requireFeedbackBatch(project, taskId, batchId);
    return { taskId, batchId, createdAt, note: request.note, items, status: delivery.status === 'submitting' ? 'unknown' : delivery.status };
  } },
};
