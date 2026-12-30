import type { ArtboardDocumentV1 } from '@designcanvas/core';
import { intersectRegions, isDesignPixel, nearestStableNode, pointInFrame, visibleFrameRect } from './hit-test.js';

type Point = { x: number; y: number };
type HoverTarget = { board: ArtboardDocumentV1; start?: Point | undefined };

export function screenPoint(frame: HTMLIFrameElement, event: MouseEvent): Point {
  const rect = frame.getBoundingClientRect();
  return { x: rect.x + event.clientX * rect.width / frame.clientWidth, y: rect.y + event.clientY * rect.height / frame.clientHeight };
}

export function attachFrameHover(frame: HTMLIFrameElement, mode: 'select' | 'comment', current: () => HoverTarget | undefined) {
  const doc = frame.contentDocument;
  const canvas = frame.closest<HTMLElement>('.dc-canvas');
  const world = frame.closest('.canvas-world');
  const view = frame.ownerDocument.defaultView;
  if (!doc || !canvas || !world || !view) return () => {};

  const overlay = frame.ownerDocument.createElement('div');
  overlay.className = 'dc-element-hover ' + mode + '-hover';
  overlay.setAttribute('aria-hidden', 'true');
  let point: Point | undefined;
  let animation = 0;
  let board: ArtboardDocumentV1 | undefined;
  let ids = new Set<string>();

  const measure = () => {
    if (!point || canvas.dataset.tool !== mode || frame.contentDocument !== doc) return;
    const target = current();
    if (!target || !isDesignPixel(frame, point.x, point.y)) return;
    const clip = visibleFrameRect(frame);
    if (!clip) return;
    const { start } = target;
    if (start) return intersectRegions(clip, {
      x: Math.min(start.x, point.x), y: Math.min(start.y, point.y),
      width: Math.abs(point.x - start.x), height: Math.abs(point.y - start.y),
    });
    if (board !== target.board) {
      board = target.board;
      ids = new Set(board.nodes.filter(node => !node.hidden).map(node => node.id));
    }
    const node = nearestStableNode(pointInFrame(frame, point.x, point.y), ids);
    if (!node) return mode === 'comment' ? clip : undefined;
    const bounds = node.getBoundingClientRect();
    const rect = frame.getBoundingClientRect();
    const sx = rect.width / frame.clientWidth;
    const sy = rect.height / frame.clientHeight;
    return intersectRegions(clip, {
      x: rect.x + bounds.x * sx, y: rect.y + bounds.y * sy,
      width: bounds.width * sx, height: bounds.height * sy,
    });
  };
  const draw = () => {
    animation = 0;
    const box = measure();
    if (!box) { overlay.remove(); return; }
    Object.assign(overlay.style, { left: box.x + 'px', top: box.y + 'px', width: box.width + 'px', height: box.height + 'px' });
    if (!overlay.isConnected) canvas.append(overlay);
  };
  const schedule = () => {
    if (point && !animation) animation = view.requestAnimationFrame(draw);
  };
  const observer = new MutationObserver(schedule);
  const clear = () => {
    observer.disconnect();
    view.cancelAnimationFrame(animation);
    animation = 0;
    point = undefined;
    overlay.remove();
  };
  const move = (event: PointerEvent) => {
    if (canvas.dataset.tool !== mode || (mode === 'select' && event.buttons)) { clear(); return; }
    if (!point) {
      observer.observe(world, { attributes: true, attributeFilter: ['style'] });
      observer.observe(canvas, { attributes: true, attributeFilter: ['data-tool'] });
    }
    point = screenPoint(frame, event);
    schedule();
  };
  doc.addEventListener('pointermove', move, true);
  doc.addEventListener('pointerdown', clear, true);
  doc.addEventListener('pointercancel', clear, true);
  doc.addEventListener('pointerleave', clear);
  doc.addEventListener('scroll', schedule, true);
  view.addEventListener('resize', schedule);
  return () => {
    clear();
    doc.removeEventListener('pointermove', move, true);
    doc.removeEventListener('pointerdown', clear, true);
    doc.removeEventListener('pointercancel', clear, true);
    doc.removeEventListener('pointerleave', clear);
    doc.removeEventListener('scroll', schedule, true);
    view.removeEventListener('resize', schedule);
  };
}
