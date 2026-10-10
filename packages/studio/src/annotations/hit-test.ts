import { editorChromeElements, isEditorChrome } from './editor-chrome.js';
export interface Region { x: number; y: number; width: number; height: number }
// Product precision/work contract, not a proof over the continuous CSS plane.
const OWNERSHIP_STEP = 0.25;
export interface RegionBudget { remaining: number; exhausted: boolean }
export const createRegionBudget = (): RegionBudget => ({ remaining: 32000, exhausted: false });
function elementAt(document: Document, x: number, y: number, budget?: RegionBudget): Element | null {
  if (budget) {
    if (budget.remaining <= 0) { budget.exhausted = true; return null; }
    budget.remaining--;
  }
  return document.elementFromPoint(x, y);
}
/** Passive previews ignore pointer events, so only their exact host counts as pixels.
 * An arbitrary same-board descendant (Edit button, toolbar, etc.) is Studio chrome. */
export function isDesignPixel(frame: HTMLIFrameElement, x: number, y: number, budget?: RegionBudget): boolean {
  const top = elementAt(frame.ownerDocument, x, y, budget);
  const passiveHost = top === frame.parentElement && top?.classList.contains('virtual-artboard') && frame.ownerDocument.defaultView?.getComputedStyle(frame).pointerEvents === 'none';
  if (top !== frame && !passiveHost) return false;
  const inner = pointInFrame(frame, x, y, budget);
  return !!inner && !isEditorChrome(inner);
}
export function intersectRegions(a: Region, b: Region): Region | undefined {
  const x = Math.max(a.x, b.x); const y = Math.max(a.y, b.y);
  const width = Math.min(a.x + a.width, b.x + b.width) - x; const height = Math.min(a.y + a.height, b.y + b.height) - y;
  return width > 0 && height > 0 ? { x, y, width, height } : undefined;
}
/** Clip in viewport coordinates, including scroll containers and transformed ancestors. */
export function visibleFrameRect(frame: HTMLIFrameElement): Region | undefined {
  const view = frame.ownerDocument.defaultView; if (!view) return;
  let rect = intersectRegions(frame.getBoundingClientRect(), { x: 0, y: 0, width: view.innerWidth, height: view.innerHeight });
  for (let element: HTMLElement | null = frame; element && rect; element = element.parentElement) {
    const style = view.getComputedStyle(element);
    if (style.display === 'none' || style.visibility === 'hidden' || Number(style.opacity) === 0) return;
    if (element === frame) continue;
    const bounds = element.getBoundingClientRect(); const sx = element.offsetWidth ? bounds.width / element.offsetWidth : 1; const sy = element.offsetHeight ? bounds.height / element.offsetHeight : 1;
    const clipX = style.overflowX !== 'visible'; const clipY = style.overflowY !== 'visible';
    if (clipX || clipY) rect = intersectRegions(rect, { x: clipX ? bounds.x + element.clientLeft * sx : rect.x, y: clipY ? bounds.y + element.clientTop * sy : rect.y, width: clipX ? element.clientWidth * sx : rect.width, height: clipY ? element.clientHeight * sy : rect.height });
  }
  return rect;
}
export function preferredRegion(a: Region | undefined, b: Region | undefined): Region | undefined {
  if (!a) return b; if (!b) return a;
  const order = b.width * b.height - a.width * a.height || a.y - b.y || a.x - b.x || a.width - b.width || a.height - b.height;
  return order > 0 ? b : a;
}
function largestRectangle(x: number[], y: number[], owned: (row: number, col: number) => boolean, guard = 0): Region | undefined {
  const heights = new Array<number>(x.length - 1).fill(0); let best: Region | undefined;
  for (let row = 0; row < y.length - 1; row++) {
    for (let col = 0; col < heights.length; col++) heights[col] = owned(row, col) ? heights[col]! + y[row + 1]! - y[row]! : 0;
    const stack: number[] = [];
    for (let col = 0; col <= heights.length; col++) {
      const height = heights[col] ?? 0;
      while (stack.length && heights[stack.at(-1)!]! > height) {
        const h = heights[stack.pop()!]!; const left = stack.length ? stack.at(-1)! + 1 : 0;
        const candidate = { x: x[left]! + guard, y: y[row + 1]! - h + guard, width: x[col]! - x[left]! - guard * 2, height: h - guard * 2 };
        if (candidate.width > 0 && candidate.height > 0) best = preferredRegion(best, candidate);
      }
      stack.push(col);
    }
  }
  return best;
}
/** Only overlay intersections get the fine lattice. Every accepted cell has nine
 * real ownership probes (corners/edge midpoints/center), and candidates are inset
 * by one full precision step on all four sides. Shared vertices are queried once. */
function refineRegion(frame: HTMLIFrameElement, region: Region, budget: RegionBudget): Region | undefined {
  const nx = Math.ceil(region.width / OWNERSHIP_STEP); const ny = Math.ceil(region.height / OWNERSHIP_STEP);
  const stride = nx * 2 + 1; const samples = stride * (ny * 2 + 1);
  // Two native queries per probe at most. Bound allocation and work before scanning.
  if (samples * 2 > budget.remaining) { budget.exhausted = true; return; }
  const cache = new Int8Array(samples);
  const probe = (ix: number, iy: number) => {
    const key = iy * stride + ix;
    if (!cache[key]) cache[key] = isDesignPixel(frame, region.x + region.width * ix / (nx * 2), region.y + region.height * iy / (ny * 2), budget) ? 1 : -1;
    return cache[key] === 1;
  };
  const x = Array.from({ length: nx + 1 }, (_, i) => region.x + region.width * i / nx);
  const y = Array.from({ length: ny + 1 }, (_, i) => region.y + region.height * i / ny);
  return largestRectangle(x, y, (row, col) => {
    for (let iy = row * 2; iy <= row * 2 + 2; iy++) for (let ix = col * 2; ix <= col * 2 + 2; ix++) if (!probe(ix, iy)) return false;
    return true;
  }, OWNERSHIP_STEP);
}
/** Large bbox-free rectangles stay coarse; curved/transformed chrome is resolved
 * locally. Return the largest verified candidate, ties by top/left/width/height.
 * Budget exhaustion invalidates the entire resolution, never a partial proof. */
export function visibleRegion(frame: HTMLIFrameElement, requested: Region, budget = createRegionBudget()): Region | undefined {
  const clip = visibleFrameRect(frame); if (!clip) return;
  const region = intersectRegions(clip, requested); if (!region) return;
  const document = frame.ownerDocument;
  const board = frame.closest('[data-dc-artboard]');
  const chrome: Region[] = [];
  const xs = new Set([region.x, region.x + region.width]); const ys = new Set([region.y, region.y + region.height]);
  const addEdges = (bounds: Region) => {
    const rect = intersectRegions(bounds, region); if (!rect) return;
    xs.add(rect.x); xs.add(rect.x + rect.width); ys.add(rect.y); ys.add(rect.y + rect.height);
  };
  for (const element of document.body.querySelectorAll('*')) {
    if (element === frame || element.contains(frame)) continue;
    const bounds = intersectRegions(element.getBoundingClientRect(), region); if (!bounds) continue;
    addEdges(bounds);
    const owner = element.closest('[data-dc-artboard]');
    const style = document.defaultView!.getComputedStyle(element);
    if ((!owner || owner === board) && style.pointerEvents !== 'none' && style.visibility !== 'hidden') {
      chrome.push(bounds);
    }
  }
  if (frame.contentDocument) {
    const bounds = frame.getBoundingClientRect(); const sx = bounds.width / frame.clientWidth; const sy = bounds.height / frame.clientHeight;
    for (const element of editorChromeElements(frame.contentDocument)) {
      const rect = element.getBoundingClientRect();
      const projected = { x: bounds.x + rect.x * sx, y: bounds.y + rect.y * sy, width: rect.width * sx, height: rect.height * sy };
      addEdges(projected);
      const overlap = intersectRegions(projected, region); if (overlap) chrome.push(overlap);
    }
  }
  const x = [...xs].sort((a, b) => a - b); const y = [...ys].sort((a, b) => a - b);
  if ((x.length - 1) * (y.length - 1) > budget.remaining) { budget.exhausted = true; return; }
  const columns = x.length - 1; const rows = y.length - 1;
  const uncertain = new Uint8Array(columns * rows);
  let best = largestRectangle(x, y, (row, col) => {
    const cell = { x: x[col]!, y: y[row]!, width: x[col + 1]! - x[col]!, height: y[row + 1]! - y[row]! };
    if (chrome.some(rect => intersectRegions(rect, cell))) { uncertain[row * columns + col] = 1; return false; }
    return isDesignPixel(frame, cell.x + cell.width / 2, cell.y + cell.height / 2, budget);
  });
  // Rejoin adjacent overlay cells before refining: unrelated bbox edges must not
  // split a valid fine-grid rectangle or add guard bands through its interior.
  const patches: Region[] = [];
  for (let key = 0; key < uncertain.length; key++) {
    if (uncertain[key] !== 1) continue;
    const stack = [key]; uncertain[key] = 2;
    let left = columns; let right = 0; let top = rows; let bottom = 0;
    while (stack.length) {
      const next = stack.pop()!; const row = Math.floor(next / columns); const col = next % columns;
      left = Math.min(left, col); right = Math.max(right, col); top = Math.min(top, row); bottom = Math.max(bottom, row);
      const neighbors = [col > 0 ? next - 1 : -1, col < columns - 1 ? next + 1 : -1, next - columns, next + columns];
      for (const neighbor of neighbors) if (neighbor >= 0 && neighbor < uncertain.length && uncertain[neighbor] === 1) { uncertain[neighbor] = 2; stack.push(neighbor); }
    }
    patches.push({ x: x[left]!, y: y[top]!, width: x[right + 1]! - x[left]!, height: y[bottom + 1]! - y[top]! });
  }
  patches.sort((a, b) => b.width * b.height - a.width * a.height || a.y - b.y || a.x - b.x);
  for (const cell of patches) {
    if (cell.width <= OWNERSHIP_STEP * 2 || cell.height <= OWNERSHIP_STEP * 2) continue;
    if (best && (cell.width - OWNERSHIP_STEP * 2) * (cell.height - OWNERSHIP_STEP * 2) < best.width * best.height) continue;
    best = preferredRegion(best, refineRegion(frame, cell, budget));
    if (budget.exhausted) return;
  }
  return budget.exhausted ? undefined : best;
}
export function logicalRegion(region: Region, frame: Region, size: { width: number; height: number }): Region {
  const x = Math.max(0, Math.min(frame.width, region.x - frame.x));
  const y = Math.max(0, Math.min(frame.height, region.y - frame.y));
  const right = Math.max(x, Math.min(frame.width, region.x + region.width - frame.x));
  const bottom = Math.max(y, Math.min(frame.height, region.y + region.height - frame.y));
  const scaleX = size.width / frame.width; const scaleY = size.height / frame.height;
  const precise = (value: number) => Math.round(value * 1e6) / 1e6;
  return { x: precise(x * scaleX), y: precise(y * scaleY), width: precise((right - x) * scaleX), height: precise((bottom - y) * scaleY) };
}
export function nearestStableNode(element: Element | null, ids: Set<string>): Element | undefined {
  for (let node = element; node; node = node.parentElement) if (ids.has(node.getAttribute('data-dc-id') ?? '')) return node;
  return undefined;
}
export function pointInFrame(frame: HTMLIFrameElement, x: number, y: number, budget?: RegionBudget): Element | null {
  const rect = frame.getBoundingClientRect();
  if (!rect.width || !rect.height || x < rect.x || y < rect.y || x > rect.right || y > rect.bottom) return null;
  try { return frame.contentDocument ? elementAt(frame.contentDocument, (x - rect.x) * frame.clientWidth / rect.width, (y - rect.y) * frame.clientHeight / rect.height, budget) : null; }
  catch { return null; } // Only same-origin frames are eligible.
}
