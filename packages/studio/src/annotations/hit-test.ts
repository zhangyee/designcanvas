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
function elementsAt(document: Document, x: number, y: number, budget: RegionBudget): Element[] {
  if (budget.remaining <= 0) { budget.exhausted = true; return []; }
  budget.remaining--;
  return document.elementsFromPoint(x, y);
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
function largestRectangle(x: number[], y: number[], owned: (row: number, col: number) => boolean, project: (region: Region) => Region | undefined): Region | undefined {
  const heights = new Array<number>(x.length - 1).fill(0); let best: Region | undefined; let raw: Region | undefined;
  for (let row = 0; row < y.length - 1; row++) {
    for (let col = 0; col < heights.length; col++) heights[col] = owned(row, col) ? heights[col]! + y[row + 1]! - y[row]! : 0;
    const stack: number[] = [];
    for (let col = 0; col <= heights.length; col++) {
      const height = heights[col] ?? 0;
      while (stack.length && heights[stack.at(-1)!]! > height) {
        const h = heights[stack.pop()!]!; const left = stack.length ? stack.at(-1)! + 1 : 0;
        const rectangle = { x: x[left]!, y: y[row + 1]! - h, width: x[col]! - x[left]!, height: h };
        const candidate = project(rectangle);
        if (candidate && preferredRegion(best, candidate) === candidate) { best = candidate; raw = rectangle; }
      }
      stack.push(col);
    }
  }
  return raw;
}
/** Compress only known rejected lattice cells. Unknown space remains optimistic:
 * it cannot be discarded merely because another local patch has a larger result. */
function nextCandidate(domain: Region, blocked: Region[], project: (region: Region) => Region | undefined, budget: RegionBudget): Region | undefined {
  const x = [...new Set([domain.x, domain.x + domain.width, ...blocked.flatMap(rect => [rect.x, rect.x + rect.width])])].sort((a, b) => a - b);
  const y = [...new Set([domain.y, domain.y + domain.height, ...blocked.flatMap(rect => [rect.y, rect.y + rect.height])])].sort((a, b) => a - b);
  const stride = x.length; const cells = stride * y.length;
  // The proof budget also bounds compressed-grid allocation; no pixel-area array.
  if (cells > 32000) { budget.exhausted = true; return; }
  const coverage = new Int32Array(cells);
  const columns = new Map(x.map((value, index) => [value, index])); const rows = new Map(y.map((value, index) => [value, index]));
  for (const rect of blocked) {
    const left = columns.get(rect.x)!; const right = columns.get(rect.x + rect.width)!;
    const top = rows.get(rect.y)!; const bottom = rows.get(rect.y + rect.height)!;
    coverage[top * stride + left]!++; coverage[top * stride + right]!--;
    coverage[bottom * stride + left]!--; coverage[bottom * stride + right]!++;
  }
  for (let row = 0; row < y.length; row++) for (let col = 0; col < stride; col++) {
    const key = row * stride + col;
    coverage[key] = coverage[key]! + (col ? coverage[key - 1]! : 0) + (row ? coverage[key - stride]! : 0) - (row && col ? coverage[key - stride - 1]! : 0);
  }
  return largestRectangle(x, y, (row, col) => coverage[row * stride + col] === 0, project);
}
interface OwnershipHit { owned: boolean; chrome: Element[] }
interface MaskSupport { cells: Set<string>; pending: [number, number][]; cursor: number }
interface OwnershipLayer { bounds: Region[]; cache: Map<string, OwnershipHit>; masks: Map<Element, MaskSupport>; hit: (x: number, y: number) => OwnershipHit }
/** The portion of a candidate nearest a layout box: intersection, edge, or corner.
 * Outside a box, probe the actual ownership frontier, not an assumed bbox cutoff.
 * A clear frontier certifies the farther coarse strip; no fixed bbox padding or
 * circle/transform-specific approximation is used. */
function frontier(candidate: Region, bounds: Region): Region {
  const axis = (start: number, length: number, boxStart: number, boxLength: number): [number, number] => {
    if (start + length < boxStart) return [start + length, 0];
    if (start > boxStart + boxLength) return [start, 0];
    const left = Math.max(start, boxStart); return [left, Math.min(start + length, boxStart + boxLength) - left];
  };
  const [x, width] = axis(candidate.x, candidate.width, bounds.x, bounds.width);
  const [y, height] = axis(candidate.y, candidate.height, bounds.y, bounds.height);
  return { x, y, width, height };
}
/** One global optimistic maximum is proved at a time. A failing native hit rejects
 * its shared 0.25px lattice cell and the global search runs again; it never chooses
 * separate coarse/fine winners. A verified winner is therefore at least as large
 * (with the same deterministic ties) as every remaining possible candidate. */
export function visibleRegion(frame: HTMLIFrameElement, requested: Region, budget = createRegionBudget()): Region | undefined {
  const clip = visibleFrameRect(frame); if (!clip) return;
  const region = intersectRegions(clip, requested); if (!region) return;
  const document = frame.ownerDocument;
  // A real-hit halo can prove that a requested edge needs no artificial inset.
  // Known viewport/overflow clipping edges are geometric limits, not chrome.
  const domain = intersectRegions(clip, { x: region.x - OWNERSHIP_STEP, y: region.y - OWNERSHIP_STEP, width: region.width + OWNERSHIP_STEP * 2, height: region.height + OWNERSHIP_STEP * 2 })!;
  const cellAxis = (value: number, start: number, length: number): [number, number] => {
    const index = (value - start) / OWNERSHIP_STEP;
    // A failed shared vertex/edge invalidates both incident cells.
    const first = Math.max(0, Math.ceil(index - 1 - 1e-8)); const last = Math.min(Math.ceil(length / OWNERSHIP_STEP), Math.floor(index + 1e-8) + 1);
    const left = start + first * OWNERSHIP_STEP; return [left, Math.min(start + length, start + last * OWNERSHIP_STEP) - left];
  };
  const blocked: Region[] = [];
  const frameBounds = frame.getBoundingClientRect();
  const center = { x: frameBounds.x + frameBounds.width / 2, y: frameBounds.y + frameBounds.height / 2 };
  if (!frame.contentDocument?.documentElement || !pointInFrame(frame, center.x, center.y, budget)) return;
  // With a root element, CSSOM elementFromPoint returns null only outside the
  // native document viewport (or without a viewport). Discover its actual axis
  // limits with real hits: Chromium's rounded limit can precede the layout edge.
  // Reject whole viewport bands, not thousands of identical per-pixel failures.
  // https://drafts.csswg.org/cssom-view/#dom-document-elementfrompoint
  for (const vertical of [false, true]) {
    const start = vertical ? domain.y : domain.x; const length = vertical ? domain.height : domain.width;
    for (const direction of [1, -1]) {
      for (let value = direction === 1 ? start : start + length; value >= start && value <= start + length; value += direction * OWNERSHIP_STEP) {
        if (pointInFrame(frame, vertical ? center.x : value, vertical ? value : center.y, budget)) break;
        if (budget.exhausted) return;
        const [edge, extent] = cellAxis(value, start, length);
        blocked.push(vertical ? { x: domain.x, y: edge, width: domain.width, height: extent } : { x: edge, y: domain.y, width: extent, height: domain.height });
      }
    }
  }
  const project = (raw: Region): Region | undefined => {
    const left = raw.x === clip.x ? raw.x : raw.x + OWNERSHIP_STEP;
    const top = raw.y === clip.y ? raw.y : raw.y + OWNERSHIP_STEP;
    const right = raw.x + raw.width === clip.x + clip.width ? raw.x + raw.width : raw.x + raw.width - OWNERSHIP_STEP;
    const bottom = raw.y + raw.height === clip.y + clip.height ? raw.y + raw.height : raw.y + raw.height - OWNERSHIP_STEP;
    const result = intersectRegions(region, { x: left, y: top, width: right - left, height: bottom - top });
    return result && result.width >= OWNERSHIP_STEP - 1e-8 && result.height >= OWNERSHIP_STEP - 1e-8 ? result : undefined;
  };
  const layers: OwnershipLayer[] = [{ bounds: [], cache: new Map(), masks: new Map(), hit: (x, y) => {
    const top = elementAt(document, x, y, budget);
    return { owned: top === frame || (top === frame.parentElement && top?.classList.contains('virtual-artboard') === true && document.defaultView!.getComputedStyle(frame).pointerEvents === 'none'), chrome: [] };
  } }];
  for (const element of document.body.querySelectorAll('*')) {
    if (element === frame || element.contains(frame)) continue;
    const style = document.defaultView!.getComputedStyle(element);
    const bounds = element.getBoundingClientRect();
    if (bounds.width && bounds.height && style.pointerEvents !== 'none' && style.visibility !== 'hidden') layers[0]!.bounds.push(bounds);
  }
  if (frame.contentDocument) {
    const bounds = frame.getBoundingClientRect(); const sx = bounds.width / frame.clientWidth; const sy = bounds.height / frame.clientHeight;
    const innerDocument = frame.contentDocument;
    const chromeElements = new Set(editorChromeElements(innerDocument));
    const layer: OwnershipLayer = { bounds: [], cache: new Map(), masks: new Map(), hit: (x, y) => {
      // One native stack supplies both top ownership and each hidden tool's
      // local support, including design painted by BODY/HTML pseudo-elements.
      const stack = elementsAt(innerDocument, (x - bounds.x) / sx, (y - bounds.y) / sy, budget);
      return { owned: !!stack[0] && !chromeElements.has(stack[0]), chrome: stack.filter(element => chromeElements.has(element)) };
    } };
    for (const element of chromeElements) {
      const style = frame.contentWindow!.getComputedStyle(element);
      if (style.pointerEvents === 'none' || style.visibility === 'hidden') continue;
      const rect = element.getBoundingClientRect();
      if (rect.width && rect.height) layer.bounds.push({ x: bounds.x + rect.x * sx, y: bounds.y + rect.y * sy, width: rect.width * sx, height: rect.height * sy });
    }
    layers.push(layer);
  } else return;
  const rejectedPoints = new Set<string>();
  const reject = (x: number, y: number) => {
    const key = `${x},${y}`; if (rejectedPoints.has(key)) return;
    rejectedPoints.add(key);
    const [left, width] = cellAxis(x, domain.x, domain.width); const [top, height] = cellAxis(y, domain.y, domain.height);
    if (width > 0 && height > 0) blocked.push({ x: left, y: top, width, height });
  };
  const columns = Math.ceil(domain.width / OWNERSHIP_STEP); const rows = Math.ceil(domain.height / OWNERSHIP_STEP);
  const enqueue = (support: MaskSupport, col: number, row: number) => {
    if (col < 0 || row < 0 || col >= columns || row >= rows) return;
    const key = `${col},${row}`; if (support.cells.has(key)) return;
    support.cells.add(key); support.pending.push([col, row]);
  };
  const probe = (layer: OwnershipLayer, x: number, y: number): OwnershipHit => {
    // Rectangles are half-open at physical clipping limits, as DOM layout is.
    const px = Math.min(x, clip.x + clip.width - 1e-6); const py = Math.min(y, clip.y + clip.height - 1e-6);
    const key = `${px},${py}`;
    let hit = layer.cache.get(key);
    if (!hit) {
      hit = layer.hit(px, py); layer.cache.set(key, hit);
      if (hit.owned) for (const element of hit.chrome) {
        let support = layer.masks.get(element);
        if (!support) { support = { cells: new Set(), pending: [], cursor: 0 }; layer.masks.set(element, support); }
        // Evidence belongs to this tool and these incident precision cells.
        const ix = (x - domain.x) / OWNERSHIP_STEP; const iy = (y - domain.y) / OWNERSHIP_STEP;
        for (let row = Math.ceil(iy - 1 - 1e-8); row <= Math.floor(iy + 1e-8); row++) for (let col = Math.ceil(ix - 1 - 1e-8); col <= Math.floor(ix + 1e-8); col++) enqueue(support, col, row);
      }
    }
    if (!hit.owned) reject(x, y);
    return hit;
  };
  const quickCheck = (layer: OwnershipLayer, rect: Region): boolean => {
    // Find cheap counterexamples before allocating/scanning any fine frontier.
    for (const [dx, dy] of [[0.5, 0.5], [0, 0], [1, 1], [1, 0], [0, 1], [0.5, 0], [0.5, 1], [0, 0.5], [1, 0.5]]) {
      if (!probe(layer, rect.x + rect.width * dx!, rect.y + rect.height * dy!).owned) return false;
    }
    return true;
  };
  const samples = (start: number, length: number, origin: number) => {
    const step = OWNERSHIP_STEP / 2;
    const first = Math.floor((start - origin) / step) + 1;
    const last = Math.ceil((start + length - origin) / step) - 1;
    const inside = Math.max(0, last - first + 1);
    return { count: length ? inside + 2 : 1, at: (index: number) => index === 0 ? start : index <= inside ? origin + (first + index - 1) * step : start + length };
  };
  const verify = (layer: OwnershipLayer, rect: Region): boolean => {
    const x = samples(rect.x, rect.width, domain.x); const y = samples(rect.y, rect.height, domain.y);
    // Shared half-step vertices supply all nine probes for every precision cell.
    // Count distinct points before scanning, without allocating an area bitmap.
    if (x.count * y.count > budget.remaining + layer.cache.size) { budget.exhausted = true; return false; }
    for (let row = 0; row < y.count; row++) for (let col = 0; col < x.count; col++) {
      if (!probe(layer, x.at(col), y.at(row)).owned) return false;
    }
    return true;
  };
  const verifyMasks = (layer: OwnershipLayer): boolean => {
    let valid = true;
    while (true) {
      // A different tool's expansion can discover another component of a tool
      // already visited. Drain every local queue before accepting the proof.
      const next = [...layer.masks].find(([, support]) => support.cursor < support.pending.length);
      if (!next) return valid;
      const [element, support] = next;
      while (support.cursor < support.pending.length) {
        if (budget.exhausted) return false;
        const [col, row] = support.pending[support.cursor++]!;
        const left = domain.x + col * OWNERSHIP_STEP; const top = domain.y + row * OWNERSHIP_STEP;
        const width = Math.min(OWNERSHIP_STEP, domain.x + domain.width - left); const height = Math.min(OWNERSHIP_STEP, domain.y + domain.height - top);
        let present = false;
        // Follow the actual underlying hit support in 2D, not the covering design
        // or the candidate. Shared nine-point cells stop after a clear guard ring.
        for (let dy = 0; dy <= 2; dy++) for (let dx = 0; dx <= 2; dx++) {
          const hit = probe(layer, left + width * dx / 2, top + height * dy / 2);
          if (!hit.owned) valid = false;
          if (hit.chrome.includes(element)) present = true;
        }
        if (present) for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) enqueue(support, col + dx, row + dy);
      }
    }
  };
  while (!budget.exhausted) {
    const candidate = nextCandidate(domain, blocked, project, budget); if (!candidate) return;
    let valid = true;
    // Reject an entirely covered frame before spending work on its inner tools.
    if (!probe(layers[0]!, candidate.x + candidate.width / 2, candidate.y + candidate.height / 2).owned) continue;
    // Inner tools are local; discover their counterexamples before revisiting
    // the many outer shell frontiers after every precision-cell refinement.
    const work = [...layers].reverse().map(layer => ({ layer, frontiers: layer.bounds.map(bounds => frontier(candidate, bounds)).sort((a, b) => b.width * b.height - a.width * a.height || a.width + a.height - b.width - b.height) }));
    // Counterexamples in either document precede expensive proof of either one.
    // Otherwise each small inner-tool refinement would rescan the shell frontier.
    for (const { layer, frontiers } of work) {
      // Bounds are a work-discovery index only. Even disjoint layout boxes have
      // their nearest *actual hit* frontier checked, including outside-bbox hits.
      if (!quickCheck(layer, candidate)) { valid = false; break; }
      for (const edge of frontiers) if (!quickCheck(layer, edge)) { valid = false; break; }
      if (!valid || budget.exhausted) break;
    }
    if (valid) for (const { layer, frontiers } of work) {
      for (const edge of frontiers) if (!verify(layer, edge)) { valid = false; break; }
      // Fine frontiers can discover new hidden tools. Expand only those tools'
      // local support; a masked handle never requests a whole-candidate raster.
      if (valid) valid = verifyMasks(layer);
      if (!valid || budget.exhausted) break;
    }
    if (budget.exhausted) return;
    if (valid) return project(candidate);
  }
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
