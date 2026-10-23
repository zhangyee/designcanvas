import type { ArtboardDocumentV1, TaskReadView } from '@designcanvas/core';
import { record } from '../editor/commands.js';
export interface CanvasTransform { x: number; y: number; zoom: number }
export interface CanvasBounds { x: number; y: number; width: number; height: number }
const boundedZoom = (zoom: number) => Math.max(.01, Math.min(8, Number.isFinite(zoom) ? zoom : 1));
/** Preserve the world coordinate beneath a viewport-local pointer. */
export function zoomAt(transform: CanvasTransform, point: { x: number; y: number }, nextZoom: number): CanvasTransform {
  const zoom = boundedZoom(nextZoom); const ratio = zoom / transform.zoom;
  return { x: point.x - (point.x - transform.x) * ratio, y: point.y - (point.y - transform.y) * ratio, zoom };
}
export function fitBounds(bounds: CanvasBounds, viewport: { width: number; height: number }, padding: number): CanvasTransform {
  const zoom = boundedZoom(Math.min(Math.max(1, viewport.width - padding * 2) / Math.max(1, bounds.width), Math.max(1, viewport.height - padding * 2) / Math.max(1, bounds.height)));
  return { x: (viewport.width - bounds.width * zoom) / 2 - bounds.x * zoom, y: (viewport.height - bounds.height * zoom) / 2 - bounds.y * zoom, zoom };
}
export function artboardLayouts(manifest: TaskReadView | undefined, documents: Record<string, ArtboardDocumentV1>): Array<CanvasBounds & { id: string; variantId: string }> {
  let nextX = 0;
  return manifest?.variants.flatMap(variant => variant.artboards.map(board => {
    const document = documents[board.id]; const home = document?.projectData.dcCanvas;
    const width = document?.width ?? 800; const height = document?.height ?? 600;
    const x = record(home) && typeof home.x === 'number' && Number.isFinite(home.x) ? home.x : nextX;
    const y = record(home) && typeof home.y === 'number' && Number.isFinite(home.y) ? home.y : 0;
    nextX += width + 48;
    return { id: board.id, variantId: variant.id, x, y, width, height };
  })) ?? [];
}
