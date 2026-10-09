import type { UngroupGeometry } from '../editor/commands.js';
export interface BoardRect { x: number; y: number; width: number; height: number }
export interface SnapGuide { axis: 'x' | 'y'; position: number }
export function snapArtboard(moving: BoardRect, others: BoardRect[], tolerance: number) {
  const result = { x: moving.x, y: moving.y, guides: [] as SnapGuide[] };
  for (const axis of ['x', 'y'] as const) {
    const dimension = axis === 'x' ? 'width' : 'height'; let nearest = tolerance + Number.EPSILON;
    for (const other of others) for (const edge of [0, .5, 1]) for (const own of [0, .5, 1]) {
      const target = other[axis] + other[dimension] * edge; const delta = target - moving[axis] - moving[dimension] * own;
      if (Math.abs(delta) < nearest) { nearest = Math.abs(delta); result[axis] = moving[axis] + delta; result.guides = result.guides.filter(guide => guide.axis !== axis); result.guides.push({ axis, position: target }); }
    }
  }
  return result;
}
/** Snapshot before structural mutation; all values are new-parent CSS pixels. */
export function measureUngroup(document: Document, ids: string[]): Record<string, UngroupGeometry> {
  const result: Record<string, UngroupGeometry> = {};
  for (const id of ids) {
    const group = document.querySelector<HTMLElement>(`[data-dc-id="${id}"]`); const parent = group?.parentElement;
    if (!group || !parent) throw new Error('UNGROUP_GEOMETRY_UNAVAILABLE');
    const computed = document.defaultView!.getComputedStyle(parent);
    if (computed.display.includes('flex') || computed.display.includes('grid')) continue;
    const rect = parent.getBoundingClientRect();
    const scaleX = parent.offsetWidth ? rect.width / parent.offsetWidth : 1; const scaleY = parent.offsetHeight ? rect.height / parent.offsetHeight : 1;
    // Grapes adopts elements created in its host realm into the iframe, so
    // instanceof the iframe's HTMLElement incorrectly rejects real HTML nodes.
    for (const element of Array.from(group.children)) if (element.namespaceURI === 'http://www.w3.org/1999/xhtml' && element.hasAttribute('data-dc-id')) {
      const child = element as HTMLElement;
      const box = child.getBoundingClientRect();
      result[child.dataset.dcId!] = { x: (box.x - rect.x) / scaleX - parent.clientLeft + parent.scrollLeft, y: (box.y - rect.y) / scaleY - parent.clientTop + parent.scrollTop, width: child.offsetWidth, height: child.offsetHeight, scaleX: child.offsetWidth ? box.width / scaleX / child.offsetWidth : 1, scaleY: child.offsetHeight ? box.height / scaleY / child.offsetHeight : 1 };
    }
  }
  return result;
}
