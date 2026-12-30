import { z } from 'zod';
import { applyTransaction, DesignCanvasError, drawingCount, DrawingEditSchema, DrawingModeSchema, DrawingRegionsSchema, projectArtboard, projectionAssetObjects, UuidSchema } from '@designcanvas/core';
import type { ArtboardDocumentV1, DrawingMode, DrawingPart, DrawingRegion, ProjectContext } from '@designcanvas/core';
import { artboardDocument, HtmlArtboard } from '../../cli/src/commands/artboard.js';
import { contextCommands } from '../../cli/src/commands/context.js';
import { appendBlock, drawingRoot, editBlock, validateDraft } from './drawing-edits.js';
import { parseInput } from '../../cli/src/io.js';

const identity = z.object({ taskId: UuidSchema, drawingId: UuidSchema }).strict();
const start = identity.extend({
  regions: DrawingRegionsSchema.optional(),
  continuous: z.boolean().optional(),
  expectedCount: z.number().int().min(1).max(128).optional(),
  baseTaskRevision: z.number().int().nonnegative(),
});
const request = z.discriminatedUnion('type', [
  start.extend({ type: z.literal('begin'), artboardId: UuidSchema, mode: DrawingModeSchema.optional() }),
  start.extend({ type: z.literal('create'), variantId: UuidSchema, artboard: HtmlArtboard }),
  identity.extend({ type: z.literal('append'), index: z.number().int().nonnegative(), html: z.string().min(1).max(131072) }),
  identity.extend({ type: z.literal('edit'), index: z.number().int().nonnegative(), edit: DrawingEditSchema }),
  identity.extend({ type: z.literal('finish'), count: z.number().int().positive() }),
  identity.extend({ type: z.literal('cancel') }),
  identity.extend({ type: z.literal('check') }),
]);

interface Completion { drawingId: string; artboardId: string; revision: number }
type Listener = (task: string, completed?: Completion) => void;

interface Draft {
  regions?: DrawingRegion[] | undefined;
  expectedCount?: number | undefined;
  mode?: DrawingMode | undefined;
  drawingId: string;
  baseTaskRevision: number;
  board: ArtboardDocumentV1;
  parts: DrawingPart[];
  assetObjects?: Set<string>;
  bytes: number;
  committing: boolean;
  timings?: { receivedAt: number; visibleAt: number | null }[] | undefined;
  seen?: (at: number | null) => void;
  timer?: ReturnType<typeof setTimeout>;
}

export class Drawings {
  private drafts = new Map<string, Draft>();
  private starting = new Set<string>();
  private completed = new Map<string, { task: string; receipt: Completion }>();
  recent(task: string) {
    return [...this.completed.values()].filter(item => item.task === task).map(item => item.receipt);
  }
  private listeners = new Set<Listener>();
  subscribe(listener: Listener) {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }
  private notify(...args: Parameters<Listener>) { for (const listener of this.listeners) listener(...args); }
  private expire(task: string, draft: Draft) {
    clearTimeout(draft.timer);
    draft.timer = setTimeout(() => this.discard(task, draft), 180_000);
    draft.timer.unref();
  }
  private discard(task: string, draft: Draft, revision?: number) {
    if (this.drafts.get(task) !== draft) return;
    clearTimeout(draft.timer);
    draft.seen?.(null);
    this.drafts.delete(task);
    if (revision === undefined) return this.notify(task);
    const receipt = { drawingId: draft.drawingId, artboardId: draft.board.id, revision };
    const key = task + '/' + draft.board.id;
    this.completed.delete(key);
    this.completed.set(key, { task, receipt });
    if (this.completed.size > 256) this.completed.delete(this.completed.keys().next().value!);
    this.notify(task, receipt);
  }
  invalidate(task: string, revision: number) {
    const draft = this.drafts.get(task);
    if (draft && !draft.committing && revision > draft.baseTaskRevision) this.discard(task, draft);
  }
  dispose() {
    for (const draft of this.drafts.values()) { clearTimeout(draft.timer); draft.seen?.(null); }
    this.drafts.clear();
    this.completed.clear();
    this.listeners.clear();
  }
  snapshot(task: string, previous?: { drawingId: string; count: number }) {
    const draft = this.drafts.get(task);
    if (!draft) return null;
    const { drawingId, baseTaskRevision, board, parts } = draft;
    const offset = previous?.drawingId === drawingId ? previous.count : 0;
    return { drawingId, baseTaskRevision, mode: draft.mode, ...(offset === 0 && draft.regions ? { regions: draft.regions } : {}), expectedCount: draft.expectedCount, saving: draft.committing, artboardId: board.id, artboardRevision: board.artboardRevision, offset, parts: parts.slice(offset) };
  }
  referencesAsset(task: string, revision: number, sha: string) {
    const draft = this.drafts.get(task);
    if (!draft?.parts.length || draft.baseTaskRevision !== revision) return false;
    draft.assetObjects ??= projectionAssetObjects(projectArtboard(draft.board));
    return draft.assetObjects.has(sha);
  }
  cancel(task: string, body: unknown) {
    const { drawingId } = parseInput(z.object({ drawingId: UuidSchema }).strict(), body);
    const draft = this.drafts.get(task);
    if (!draft || draft.drawingId !== drawingId || draft.committing) return false;
    this.discard(task, draft);
    return true;
  }
  acknowledge(task: string, body: unknown) {
    const input = parseInput(z.object({ drawingId: UuidSchema, count: z.number().int().positive() }).strict(), body);
    const draft = this.drafts.get(task);
    if (!draft || draft.drawingId !== input.drawingId) return;
    const now = Date.now();
    const timing = draft.timings?.[input.count - 1];
    if (timing) timing.visibleAt ??= now;
    if (draft.parts.length === input.count) draft.seen?.(now);
  }
  async process(project: ProjectContext, body: unknown) {
    const input = parseInput(request, body);
    const { taskId, drawingId } = input;
    if (input.type === 'begin' || input.type === 'create') {
      if (this.starting.has(taskId) || this.drafts.has(taskId) || this.drafts.size + this.starting.size >= 8) {
        throw new DesignCanvasError('DRAW_BUSY', 'Finish or cancel the existing drawing first');
      }
      this.starting.add(taskId);
      try {
        const { regions } = input;
        const expectedCount = drawingCount(regions, input.expectedCount);
        const validateBounds = ({ width, height }: ArtboardDocumentV1) => {
          if (regions?.some(r => r.x + r.width > width || r.y + r.height > height)) {
            throw new DesignCanvasError('INVALID_INPUT', 'Planned region extends outside the artboard');
          }
        };
        let baseTaskRevision = input.baseTaskRevision;
        let artboardId: string;
        if (input.type === 'create') {
          const first = artboardDocument(input.artboard);
          validateBounds(first);
          if (!first.nodes.some(node => !node.hidden)) throw new DesignCanvasError('INVALID_INPUT', 'Drawing requires a visible first section');
          const saved = await applyTransaction(project, {
            schemaVersion: 1, taskId, baseTaskRevision,
            operations: [{ type: 'artboard.create', variantId: input.variantId, artboard: first }],
          });
          baseTaskRevision = saved.revision;
          artboardId = first.id;
        } else artboardId = input.artboardId;
        const { artboard } = await contextCommands.context!.execute(project, {
          schemaVersion: 1, taskId, artboardId, taskRevision: baseTaskRevision,
        }) as { artboard: ArtboardDocumentV1 };
        validateBounds(artboard);
        drawingRoot(artboard);
        const draft: Draft = {
          drawingId, baseTaskRevision, expectedCount, regions, board: artboard,
          mode: input.type === 'begin' ? input.mode : undefined,
          timings: input.continuous ? [] : undefined, parts: [], bytes: 0, committing: false,
        };
        this.drafts.set(taskId, draft);
        this.expire(taskId, draft);
        this.notify(taskId);
        return { drawingId, artboardId, baseTaskRevision };
      } finally { this.starting.delete(taskId); }
    }
    const draft = this.drafts.get(taskId);
    if (!draft || draft.drawingId !== drawingId || draft.committing) throw new DesignCanvasError('DRAW_STALE', 'Drawing expired or the design changed. Re-read before drawing.');
    if (input.type === 'check') return { active: true };
    if (input.type === 'cancel') { this.discard(taskId, draft); return { cancelled: true }; }
    if (draft.seen) throw new DesignCanvasError('DRAW_BUSY', 'Wait for the previous block');
    if (input.type === 'append' || input.type === 'edit') {
      if (input.type === 'edit' && draft.mode !== 'edit') throw new DesignCanvasError('INVALID_INPUT', 'Start an edit stream before targeting existing nodes');
      const bytes = draft.bytes + Buffer.byteLength(input.type === 'append' ? input.html : JSON.stringify(input.edit));
      if (input.index !== draft.parts.length || bytes > 2_097_152 || input.index >= (draft.expectedCount ?? 128)) throw new DesignCanvasError('INVALID_INPUT', 'Drawing block out of order or over limit');
      const board = draft.mode ? structuredClone(draft.board) : draft.board;
      const part = input.type === 'edit' ? editBlock(board, input.edit) : appendBlock(board, input.html, draft.mode === 'redesign' && input.index === 0);
      if (draft.mode === 'edit') validateDraft(board, part);
      draft.board = board;
      delete draft.assetObjects;
      draft.parts.push(part);
      draft.bytes = bytes;
      this.expire(taskId, draft);
      const receivedAt = Date.now();
      const count = draft.parts.length;
      if (draft.timings) {
        draft.timings.push({ receivedAt, visibleAt: null });
        this.notify(taskId);
        return { drawingId, count, receivedAt };
      }
      const visibleAt = await new Promise<number | null>(resolve => {
        const timer = setTimeout(() => draft.seen?.(null), 1500);
        draft.seen = at => { clearTimeout(timer); delete draft.seen; resolve(at); };
        this.notify(taskId);
      });
      if (this.drafts.get(taskId) !== draft) throw new DesignCanvasError('DRAW_STALE', 'Drawing was cancelled or superseded');
      return { drawingId, count, receivedAt, visibleAt };
    }
    if (input.count !== draft.parts.length || draft.expectedCount !== undefined && draft.expectedCount !== input.count) throw new DesignCanvasError('INVALID_INPUT', 'Incomplete drawing');
    draft.committing = true;
    let committed: number | undefined;
    this.notify(taskId);
    clearTimeout(draft.timer);
    try {
      const generationEndedAt = Date.now();
      if (draft.timings?.at(-1)?.visibleAt === null) {
        await new Promise<void>(resolve => {
          const timer = setTimeout(() => draft.seen?.(null), 1500);
          draft.seen = () => { clearTimeout(timer); delete draft.seen; resolve(); };
        });
        if (this.drafts.get(taskId) !== draft) throw new DesignCanvasError('DRAW_STALE', 'Design changed while drawing');
      }
      projectArtboard(draft.board);
      const commit = await applyTransaction(project, { schemaVersion: 1, taskId, baseTaskRevision: draft.baseTaskRevision, operations: [{ type: 'artboard.replace', artboard: draft.board }] });
      committed = commit.revision;
      return draft.timings ? { ...commit, generationEndedAt, timings: draft.timings } : commit;
    } finally { this.discard(taskId, draft, committed); }
  }
}
