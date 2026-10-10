import { editorChromeElements, isEditorChrome } from './editor-chrome.js';
export interface Region { x: number; y: number; width: number; height: number }
/** Passive previews ignore pointer events, so only their exact host counts as pixels.
 * An arbitrary same-board descendant (Edit button, toolbar, etc.) is Studio chrome. */
export function isDesignPixel(frame: HTMLIFrameElement, x: number, y: number): boolean {
  const top = frame.ownerDocument.elementFromPoint(x, y);
  const passiveHost = top === frame.parentElement && top?.classList.contains('virtual-artboard') && frame.ownerDocument.defaultView?.getComputedStyle(frame).pointerEvents === 'none';
  if (top !== frame && !passiveHost) return false;
  const inner = pointInFrame(frame, x, y);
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
/** Return one visible rectangle, never a bounding box spanning an occluded hole.
 * Shell rectangle edges partition the region; browser hit testing determines ownership
 * in each cell (including Grapes stacking contexts and passive preview frames). */
export function visibleRegion(frame: HTMLIFrameElement, requested: Region): Region | undefined {
  const clip = visibleFrameRect(frame); if (!clip) return;
  const region = intersectRegions(clip, requested); if (!region) return;
  const document = frame.ownerDocument;
  const xs = new Set([region.x, region.x + region.width]); const ys = new Set([region.y, region.y + region.height]);
  const addEdges = (bounds: Region) => {
    const rect = intersectRegions(bounds, region); if (!rect) return;
    xs.add(rect.x); xs.add(rect.x + rect.width); ys.add(rect.y); ys.add(rect.y + rect.height);
  };
  for (const element of document.body.querySelectorAll('*')) {
    if (element === frame || element.contains(frame)) continue;
    addEdges(element.getBoundingClientRect());
  }
  if (frame.contentDocument) {
    const bounds = frame.getBoundingClientRect(); const sx = bounds.width / frame.clientWidth; const sy = bounds.height / frame.clientHeight;
    for (const element of editorChromeElements(frame.contentDocument)) {
      const rect = element.getBoundingClientRect();
      addEdges({ x: bounds.x + rect.x * sx, y: bounds.y + rect.y * sy, width: rect.width * sx, height: rect.height * sy });
    }
  }
  const x = [...xs].sort((a, b) => a - b); const y = [...ys].sort((a, b) => a - b);
  const heights = new Array<number>(x.length - 1).fill(0); let best: Region | undefined;
  for (let row = 0; row < y.length - 1; row++) {
    for (let col = 0; col < heights.length; col++) {
      const visible = isDesignPixel(frame, (x[col]! + x[col + 1]!) / 2, (y[row]! + y[row + 1]!) / 2);
      heights[col] = visible ? heights[col]! + y[row + 1]! - y[row]! : 0;
    }
    const stack: number[] = [];
    for (let col = 0; col <= heights.length; col++) {
      const height = heights[col] ?? 0;
      while (stack.length && heights[stack.at(-1)!]! > height) {
        const h = heights[stack.pop()!]!; const left = stack.length ? stack.at(-1)! + 1 : 0;
        const candidate = { x: x[left]!, y: y[row + 1]! - h, width: x[col]! - x[left]!, height: h };
        if (!best || candidate.width * h > best.width * best.height) best = candidate;
      }
      stack.push(col);
    }
  }
  return best;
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
export function pointInFrame(frame: HTMLIFrameElement, x: number, y: number): Element | null {
  const rect = frame.getBoundingClientRect();
  if (!rect.width || !rect.height || x < rect.x || y < rect.y || x > rect.right || y > rect.bottom) return null;
  try { return frame.contentDocument?.elementFromPoint((x - rect.x) * frame.clientWidth / rect.width, (y - rect.y) * frame.clientHeight / rect.height) ?? null; }
  catch { return null; } // Only same-origin frames are eligible.
}
