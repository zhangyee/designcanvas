import type { CommentAnchorV1 } from '@designcanvas/core';
import type { StudioState } from '../state/studio-store.js';
import type { Region } from '../annotations/hit-test.js';
import { isDesignPixel, pointInFrame, nearestStableNode, visibleRegion, visibleFrameRect, intersectRegions, logicalRegion } from '../annotations/hit-test.js';
import { renderedFrame } from '../annotations/rendered-frame.js';
export interface CommentTargetContext { shell: HTMLElement; state: () => StudioState; onHover?: (region: Region | undefined) => void }
/** Parent listeners only. Every gesture proves current body, canonical IDs and actual pixel ownership. */
export function attachCommentTargets(frame: HTMLIFrameElement, artboardId: string, onAnchor: (anchor: CommentAnchorV1) => void, context: CommentTargetContext): () => void {
  const document = frame.contentDocument; if (!document) return () => {};
  let down: { x: number; y: number } | undefined; let dragged = false;
  const screen = (event: MouseEvent) => { const bounds = frame.getBoundingClientRect(); return { x: bounds.x + event.clientX * bounds.width / frame.clientWidth, y: bounds.y + event.clientY * bounds.height / frame.clientHeight }; };
  const current = () => {
    const state = context.state(); const board = state.artboards[artboardId];
    if (state.pending || state.textDraftDirty || state.refreshFailed || state.manifest?.readOnly || !state.manifest || !board || !context.shell.contains(frame) || frame.closest('[data-dc-artboard]')?.getAttribute('data-dc-artboard') !== artboardId || !renderedFrame(frame, board)) return;
    if (!state.manifest.variants.some(variant => variant.artboards.some(item => item.id === artboardId))) return;
    return { board, anchor: { artboardId, baseTaskRevision: state.manifest.taskRevision, baseArtboardRevision: board.artboardRevision } };
  };
  const stop = (event: Event) => { event.preventDefault(); event.stopImmediatePropagation(); };
  const click = (event: MouseEvent) => {
    stop(event); if (dragged) { dragged = false; return; }
    const value = current(); const point = screen(event); if (!value || !isDesignPixel(frame, point.x, point.y)) return;
    const node = nearestStableNode(pointInFrame(frame, point.x, point.y), new Set(value.board.nodes.filter(node => !node.hidden).map(node => node.id)));
    onAnchor({ ...value.anchor, ...(node ? { nodeId: node.getAttribute('data-dc-id')! } : {}) });
  };
  const start = (event: PointerEvent) => { stop(event); dragged = false; const point = screen(event); down = current() && isDesignPixel(frame, point.x, point.y) ? point : undefined; };
  const end = (event: PointerEvent) => {
    stop(event); const start = down; down = undefined; if (!start) return;
    const point = screen(event); if (Math.hypot(point.x - start.x, point.y - start.y) < 4) return;
    dragged = true; const value = current(); if (!value) return;
    const region = visibleRegion(frame, { x: Math.min(start.x, point.x), y: Math.min(start.y, point.y), width: Math.abs(point.x - start.x), height: Math.abs(point.y - start.y) });
    if (region) onAnchor({ ...value.anchor, region: logicalRegion(region, frame.getBoundingClientRect(), value.board) });
  };
  let animation = 0;
  const move = (event: PointerEvent) => {
    if (!context.onHover) return;
    const point = screen(event); frame.ownerDocument.defaultView!.cancelAnimationFrame(animation);
    animation = frame.ownerDocument.defaultView!.requestAnimationFrame(() => {
      const value = current(); if (!value || !isDesignPixel(frame, point.x, point.y)) { context.onHover?.(undefined); return; }
      const rect = frame.getBoundingClientRect();
      const node = nearestStableNode(pointInFrame(frame, point.x, point.y), new Set(value.board.nodes.filter(node => !node.hidden).map(node => node.id)));
      const bounds = node?.getBoundingClientRect();
      const requested = down ? { x: Math.min(down.x, point.x), y: Math.min(down.y, point.y), width: Math.abs(point.x - down.x), height: Math.abs(point.y - down.y) } : bounds ? { x: rect.x + bounds.x * rect.width / frame.clientWidth, y: rect.y + bounds.y * rect.height / frame.clientHeight, width: bounds.width * rect.width / frame.clientWidth, height: bounds.height * rect.height / frame.clientHeight } : rect;
      // Hover is transient visual feedback; committed regions still use the full
      // bounded ownership proof below. Avoid running that proof every mousemove.
      const clip = visibleFrameRect(frame); context.onHover?.(clip ? intersectRegions(clip, requested) : undefined);
    });
  };
  const leave = () => { frame.ownerDocument.defaultView!.cancelAnimationFrame(animation); context.onHover?.(undefined); };
  const cancel = () => { down = undefined; dragged = false; };
  const listeners: [string, EventListener][] = [['click', click as EventListener], ['pointerdown', start as EventListener], ['pointerup', end as EventListener], ['pointercancel', cancel], ['pointermove', move as EventListener], ['pointerleave', leave], ['mousedown', stop], ['mouseup', stop], ['dblclick', stop], ['dragstart', stop]];
  for (const [name, listener] of listeners) document.addEventListener(name, listener, true);
  return () => { leave(); for (const [name, listener] of listeners) document.removeEventListener(name, listener, true); };
}
