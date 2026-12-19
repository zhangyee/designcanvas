import type { ArtboardDocumentV1, TaskReadView } from './schema.js';

const record = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);
export interface ArtboardLayout { id: string; variantId: string; x: number; y: number; width: number; height: number }
export interface CanvasSection { id: string; title: string; subtitle: string; x: number; y: number; boards: ArtboardLayout[] }
interface CanvasPlacement { x?: number; y?: number; group?: string }
type CanvasArtboard = Pick<ArtboardLayout, 'id' | 'variantId' | 'width' | 'height'> & CanvasPlacement;
type PositionedArtboard = Pick<ArtboardLayout, 'x' | 'y' | 'width' | 'height'>;

const COLUMN_GAP = 48;
const ROW_GAP = 80;
const GROUP_GAP = 144;
const MAX_ROW_WIDTH = 4600;
const MAX_ROW_BOARDS = 4;

// 28px title line (34), 6px title margin, 19px subtitle, 36px header padding.
export const SECTION_HEADER = 95;

export function canvasArtboardPlacement(document: ArtboardDocumentV1 | undefined): CanvasPlacement {
  const home = document?.projectData.dcCanvas;
  if (!record(home)) return {};
  const group = typeof home.group === 'string' ? home.group.trim() : '';
  return {
    ...(typeof home.x === 'number' && Number.isFinite(home.x) ? { x: home.x } : {}),
    ...(typeof home.y === 'number' && Number.isFinite(home.y) ? { y: home.y } : {}),
    ...(group ? { group } : {}),
  };
}

function spaceAfterBoards(board: CanvasArtboard, left: number, top: number, obstacles: PositionedArtboard[]) {
  let x = left;
  let nextY = Infinity;
  for (const other of obstacles) {
    const right = other.x + other.width;
    const bottom = other.y + other.height;
    if (x >= right || x + board.width <= other.x || top >= bottom || top + board.height <= other.y) continue;
    x = right + COLUMN_GAP;
    nextY = Math.min(nextY, bottom + ROW_GAP);
  }
  return { x, nextY };
}

function spaceBelowBoards(board: CanvasArtboard, left: number, top: number, obstacles: PositionedArtboard[]) {
  let y = top;
  for (const other of obstacles) {
    const bottom = other.y + other.height;
    if (y >= bottom || y + board.height <= other.y || left >= other.x + other.width || left + board.width <= other.x) continue;
    y = bottom + ROW_GAP;
  }
  return y;
}

function layoutVariant(artboards: CanvasArtboard[], startY: number, layouts: Map<string, ArtboardLayout>, obstacles: PositionedArtboard[]): ArtboardLayout[] {
  const groups = new Map<string | undefined, CanvasArtboard[]>();
  for (const board of artboards) {
    if (layouts.has(board.id)) continue;
    const group = groups.get(board.group);
    if (group) group.push(board);
    else groups.set(board.group, [board]);
  }

  let rowY = startY;
  for (const group of groups.values()) {
    let rowX = 0;
    let rowHeight = 0;
    let rowCount = 0;
    for (const board of group) {
      const partial = board.x !== undefined || board.y !== undefined;
      for (;;) {
        const space = partial ? { x: rowX, nextY: Infinity } : spaceAfterBoards(board, rowX, rowY, obstacles);
        if (rowCount && (rowCount === MAX_ROW_BOARDS || space.x + board.width > MAX_ROW_WIDTH)) {
          rowY += rowHeight + ROW_GAP;
          rowX = rowHeight = rowCount = 0;
          continue;
        }
        if (space.x + board.width > MAX_ROW_WIDTH && Number.isFinite(space.nextY) && space.nextY > rowY) {
          rowY = space.nextY;
          continue;
        }
        const x = board.y !== undefined ? spaceAfterBoards(board, rowX, board.y, [...layouts.values()].sort((a, b) => a.x - b.x)).x : board.x ?? space.x;
        const y = board.x !== undefined ? spaceBelowBoards(board, board.x, rowY, [...layouts.values()].sort((a, b) => a.y - b.y)) : board.y ?? rowY;
        const layout = { id: board.id, variantId: board.variantId, x, y, width: board.width, height: board.height };
        layouts.set(board.id, layout);
        if (partial) {
          obstacles.push(layout);
          obstacles.sort((a, b) => a.x - b.x);
        }
        rowX = (board.x === undefined ? x : rowX) + board.width + COLUMN_GAP;
        rowHeight = Math.max(rowHeight, board.height + (board.x !== undefined ? y - rowY : 0));
        rowCount++;
        break;
      }
    }
    rowY += rowHeight + GROUP_GAP;
  }
  return artboards.map(({ id }) => layouts.get(id)!);
}

export function canonicalCanvasSections(manifest: TaskReadView | undefined, documents: Record<string, ArtboardDocumentV1>, zoom = 1): CanvasSection[] {
  let nextY = 0;
  const variants = manifest?.variants.filter(variant => variant.artboards.length) ?? [];
  const prepared = variants.map(variant => ({
    variant,
    artboards: variant.artboards.map(({ id }) => {
      const document = documents[id];
      return { id, variantId: variant.id, width: document?.width ?? 800, height: document?.height ?? 600, ...canvasArtboardPlacement(document) };
    }),
  }));
  const layouts = new Map<string, ArtboardLayout>();
  for (const { artboards } of prepared) {
    for (const { id, variantId, x, y, width, height } of artboards) {
      if (x !== undefined && y !== undefined) layouts.set(id, { id, variantId, x, y, width, height });
    }
  }
  const obstacles = [...layouts.values()].sort((a, b) => a.x - b.x);
  return prepared.map(({ variant, artboards }) => {
    const boards = layoutVariant(artboards, nextY, layouts, obstacles);
    const x = Math.min(...boards.map(board => board.x)); const y = Math.min(...boards.map(board => board.y));
    nextY = Math.max(nextY, ...boards.map(board => board.y + board.height)) + (ROW_GAP + SECTION_HEADER) / zoom;
    return { id: variant.id, title: variants.length === 1 ? manifest!.name : variant.name, subtitle: variants.length === 1 ? variant.name : manifest!.name, x, y: y - SECTION_HEADER / zoom, boards };
  });
}
