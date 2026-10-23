import type { ArtboardDocumentV1, TaskReadView } from '@designcanvas/core';
import { sectionLayouts } from './sections.js';
export interface CanvasTransform { x: number; y: number; zoom: number }
export interface CanvasBounds { x: number; y: number; width: number; height: number }
const boundedZoom = (zoom: number) => Math.max(.1, Math.min(8, Number.isFinite(zoom) ? zoom : 1));
/** Preserve the world coordinate beneath a viewport-local pointer. */
export function zoomAt(transform: CanvasTransform, point: { x: number; y: number }, nextZoom: number): CanvasTransform {
  const zoom = boundedZoom(nextZoom); const ratio = zoom / transform.zoom;
  return { x: point.x - (point.x - transform.x) * ratio, y: point.y - (point.y - transform.y) * ratio, zoom };
}
export function fitBounds(bounds: CanvasBounds, viewport: { width: number; height: number }, padding: number): CanvasTransform {
  const zoom = boundedZoom(Math.min(Math.max(1, viewport.width - padding * 2) / Math.max(1, bounds.width), Math.max(1, viewport.height - padding * 2) / Math.max(1, bounds.height)));
  return { x: (viewport.width - bounds.width * zoom) / 2 - bounds.x * zoom, y: (viewport.height - bounds.height * zoom) / 2 - bounds.y * zoom, zoom };
}
export function artboardLayouts(manifest: TaskReadView | undefined, documents: Record<string, ArtboardDocumentV1>, zoom = 1): Array<CanvasBounds & { id: string; variantId: string }> {
  return sectionLayouts(manifest, documents, zoom).flatMap(section => section.boards);
}
