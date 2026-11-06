import { z } from 'zod';
import { DesignCanvasError, UuidSchema, readComments, readTask } from '@designcanvas/core';
import type { ProjectContext, TaskManifestV1 } from '@designcanvas/core';
import type { ViewState } from '../../../server/src/view-state.js';
import { parseInput } from '../io.js';
import { TaskInput } from './schema.js';
import { contextCommands } from './context.js';
import type { Command } from './index.js';

const ViewInput = TaskInput.extend({ activeArtboardId: UuidSchema.optional(), selectedNodeIds: z.array(UuidSchema), selectedCanvasItemIds: z.array(UuidSchema).default([]), visibleArtboardIds: z.array(UuidSchema).default([]), dirty: z.boolean() })
  .refine(value => new Set(value.selectedCanvasItemIds).size === value.selectedCanvasItemIds.length, 'Selected canvas item IDs must be unique')
  .refine(value => value.selectedNodeIds.length === 0 || value.activeArtboardId !== undefined, 'Selected nodes require an active artboard');
const unavailable = () => new DesignCanvasError('VIEW_UNAVAILABLE', 'No live Studio view is available; open Studio and publish its view state');
async function validate(project: ProjectContext, manifest: TaskManifestV1, state: ViewState): Promise<void> {
  for (const id of state.selectedCanvasItemIds ?? []) {
    if (!manifest.canvasItems?.some(item => item.id === id)) throw new DesignCanvasError('CANVAS_ITEM_NOT_FOUND', 'View canvas item does not exist in the current manifest');
  }
  const ids = new Set(manifest.variants.flatMap(variant => variant.artboards.map(board => board.id)));
  for (const id of [...state.visibleArtboardIds, ...(state.activeArtboardId === undefined ? [] : [state.activeArtboardId])]) {
    if (!ids.has(id)) throw new DesignCanvasError('ARTBOARD_NOT_FOUND', 'View artboard does not exist in the current manifest');
  }
  for (const nodeId of state.selectedNodeIds) {
    // Reuse rendered-node provenance checks, including orphan/ambiguous targets.
    await contextCommands.context!.execute(project, { schemaVersion: 1, taskId: manifest.taskId, artboardId: state.activeArtboardId, nodeId, taskRevision: manifest.taskRevision });
  }
}
const get: Command = { async execute(project, input, context) {
  const { taskId } = parseInput(TaskInput, input);
  if (!context?.viewState) throw unavailable();
  const manifest = await readTask(project, taskId);
  const state = context.viewState.getViewState(taskId);
  if (!state) throw unavailable();
  await validate(project, manifest, state);
  const { comments } = await readComments(project, taskId);
  return { taskId, taskName: manifest.name, taskRevision: manifest.taskRevision, activeArtboardId: state.activeArtboardId ?? null, selectedNodeIds: state.selectedNodeIds, selectedCanvasItemIds: state.selectedCanvasItemIds ?? [], visibleArtboardIds: state.visibleArtboardIds, dirty: state.dirty, openCommentCount: comments.filter(comment => comment.status === 'open').length };
} };
export const viewCommands: Record<string, Command> = {
  view: get,
  'view get': get,
  'view set': { async execute(project, input, context) {
    const { taskId, schemaVersion: _, ...state } = parseInput(ViewInput, input);
    if (!context?.viewState) throw unavailable();
    await validate(project, await readTask(project, taskId), state);
    context.viewState.setViewState(taskId, state);
    return { ok: true };
  } },
};
