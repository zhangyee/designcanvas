import type { ArtboardDocumentV1, TaskReadView } from './schema.js';
const record = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);
export interface ArtboardLayout { id: string; variantId: string; x: number; y: number; width: number; height: number }
export interface CanvasSection { id: string; title: string; subtitle: string; x: number; y: number; boards: ArtboardLayout[] }
// 28px title line (34), 6px title margin, 19px subtitle, 36px header padding.
export const SECTION_HEADER = 95;
export function canonicalCanvasSections(manifest: TaskReadView | undefined, documents: Record<string, ArtboardDocumentV1>, zoom = 1): CanvasSection[] {
  let nextY = 0;
  const variants = manifest?.variants.filter(variant => variant.artboards.length) ?? [];
  return variants.map(variant => {
    let nextX = 0;
    const boards = variant.artboards.map(board => {
      const document = documents[board.id]; const home = document?.projectData.dcCanvas;
      const width = document?.width ?? 800; const height = document?.height ?? 600;
      const x = record(home) && typeof home.x === 'number' && Number.isFinite(home.x) ? home.x : nextX;
      const y = record(home) && typeof home.y === 'number' && Number.isFinite(home.y) ? home.y : nextY;
      nextX += width + 48;
      return { id: board.id, variantId: variant.id, x, y, width, height };
    });
    const x = Math.min(...boards.map(board => board.x)); const y = Math.min(...boards.map(board => board.y));
    nextY = Math.max(nextY, ...boards.map(board => board.y + board.height)) + (80 + SECTION_HEADER) / zoom;
    return { id: variant.id, title: variants.length === 1 ? manifest!.name : variant.name, subtitle: variants.length === 1 ? variant.name : manifest!.name, x, y: y - SECTION_HEADER / zoom, boards };
  });
}
