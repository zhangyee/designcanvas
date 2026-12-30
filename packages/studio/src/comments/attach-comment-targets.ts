import type { CommentAnchorV1 } from '@designcanvas/core';
import type { StudioState } from '../state/studio-store.js';
import { attachFrameHover, screenPoint } from '../annotations/frame-hover.js';
import { isDesignPixel, pointInFrame, nearestStableNode, visibleRegion, logicalRegion } from '../annotations/hit-test.js';
import { renderedFrame } from '../annotations/rendered-frame.js';
export interface CommentTargetContext { shell: HTMLElement; state: () => StudioState }
/** Parent listeners only. Every gesture proves current body, canonical IDs and actual pixel ownership. */
export function attachCommentTargets(frame: HTMLIFrameElement, artboardId: string, onAnchor: (anchor: CommentAnchorV1) => void, context: CommentTargetContext): () => void {
  const document = frame.contentDocument; if (!document) return () => {};
  let down: { x: number; y: number } | undefined; let dragged = false;
  const current = () => {
    const state = context.state(); const board = state.artboards[artboardId];
    if (state.pending || state.textDraftDirty || state.refreshFailed || state.manifest?.readOnly || !state.manifest || !board || !context.shell.contains(frame) || frame.closest('[data-dc-artboard]')?.getAttribute('data-dc-artboard') !== artboardId || !renderedFrame(frame, board)) return;
    if (!state.manifest.variants.some(variant => variant.artboards.some(item => item.id === artboardId))) return;
    return { board, anchor: { artboardId, baseTaskRevision: state.manifest.taskRevision, baseArtboardRevision: board.artboardRevision } };
  };
  const stop = (event: Event) => { event.preventDefault(); event.stopImmediatePropagation(); };
  const click = (event: MouseEvent) => {
    stop(event); if (dragged) { dragged = false; return; }
    const value = current(); const point = screenPoint(frame, event); if (!value || !isDesignPixel(frame, point.x, point.y)) return;
    const node = nearestStableNode(pointInFrame(frame, point.x, point.y), new Set(value.board.nodes.filter(node => !node.hidden).map(node => node.id)));
    onAnchor({ ...value.anchor, ...(node ? { nodeId: node.getAttribute('data-dc-id')! } : {}) });
  };
  const start = (event: PointerEvent) => { stop(event); dragged = false; const point = screenPoint(frame, event); down = current() && isDesignPixel(frame, point.x, point.y) ? point : undefined; };
  const end = (event: PointerEvent) => {
    stop(event); const start = down; down = undefined; if (!start) return;
    const point = screenPoint(frame, event); if (Math.hypot(point.x - start.x, point.y - start.y) < 4) return;
    dragged = true; const value = current(); if (!value) return;
    const region = visibleRegion(frame, { x: Math.min(start.x, point.x), y: Math.min(start.y, point.y), width: Math.abs(point.x - start.x), height: Math.abs(point.y - start.y) });
    if (region) onAnchor({ ...value.anchor, region: logicalRegion(region, frame.getBoundingClientRect(), value.board) });
  };
  const detachHover = attachFrameHover(frame, 'comment', () => {
    const value = current();
    return value && { board: value.board, start: down };
  });
  const cancel = () => { down = undefined; dragged = false; };
  const listeners: [string, EventListener][] = [['click', click as EventListener], ['pointerdown', start as EventListener], ['pointerup', end as EventListener], ['pointercancel', cancel], ['mousedown', stop], ['mouseup', stop], ['dblclick', stop], ['dragstart', stop]];
  for (const [name, listener] of listeners) document.addEventListener(name, listener, true);
  return () => { detachHover(); for (const [name, listener] of listeners) document.removeEventListener(name, listener, true); };
}
