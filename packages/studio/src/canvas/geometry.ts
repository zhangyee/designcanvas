import type { UngroupGeometry } from '../editor/commands.js';
import type { AlignmentContext } from '../editor/layout.js';
export interface BoardRect { x: number; y: number; width: number; height: number }
export interface SnapGuide { axis: 'x' | 'y'; position: number }
/** Geometry is captured before the transaction in the iframe's CSS pixels, so
 * percent offsets, stylesheet layout and Studio zoom do not become guessed px. */
export function measureAlignment(document: Document, ids: string[]): AlignmentContext {
  const elements = ids.map(id => document.querySelector<HTMLElement>(`[data-dc-id="${id}"]`));
  const parent = elements[0]?.parentElement;
  if (!parent || elements.some(element => !element || element.parentElement !== parent)) throw new Error('ALIGN_GEOMETRY_UNAVAILABLE');
  const computed = document.defaultView!.getComputedStyle(parent);
  const column = computed.flexDirection.startsWith('column');
  const mode = computed.display.includes('grid') ? 'Grid' : computed.display.includes('flex') ? column ? 'Column' : 'Row' : 'Free';
  const rect = parent.getBoundingClientRect(); const scaleX = parent.offsetWidth ? rect.width / parent.offsetWidth : 1; const scaleY = parent.offsetHeight ? rect.height / parent.offsetHeight : 1;
  const geometry: AlignmentContext['geometry'] = {};
  elements.forEach((element, index) => {
    const box = element!.getBoundingClientRect(); const style = document.defaultView!.getComputedStyle(element!);
    geometry[ids[index]!] = { x: (box.x - rect.x) / scaleX - parent.clientLeft + parent.scrollLeft, y: (box.y - rect.y) / scaleY - parent.clientTop + parent.scrollTop, width: box.width / scaleX, height: box.height / scaleY, left: parseFloat(style.left) || 0, top: parseFloat(style.top) || 0, position: style.position };
  });
  return { mode, reverse: mode === 'Grid' ? false : computed.flexDirection.endsWith('reverse') !== (!column && computed.direction === 'rtl'), crossReverse: column && computed.direction === 'rtl', inlineReverse: mode === 'Grid' && computed.direction === 'rtl', geometry };
}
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
    // Keep the unselected parent untouched. The new absolute child uses the
    // nearest existing computed containing block, not necessarily its DOM parent.
    let container: HTMLElement | null = parent;
    while (container) {
      const style = document.defaultView!.getComputedStyle(container);
      if (style.position !== 'static' || style.transform !== 'none' || style.perspective !== 'none' || style.filter !== 'none' || /layout|paint|strict|content/.test(style.contain)) break;
      container = container.parentElement;
    }
    // No positioned ancestor means the initial containing block, not the
    // static body's margin box. Its origin is the document viewport origin.
    const rect = container?.getBoundingClientRect() ?? { x: -document.defaultView!.scrollX, y: -document.defaultView!.scrollY };
    const scaleX = container?.offsetWidth ? container.getBoundingClientRect().width / container.offsetWidth : 1; const scaleY = container?.offsetHeight ? container.getBoundingClientRect().height / container.offsetHeight : 1;
    // The root scrolling element's rect already moves with document scroll.
    // Only a non-root scroll container contributes another local scroll offset.
    const scrollX = container && container !== document.scrollingElement ? container.scrollLeft : 0;
    const scrollY = container && container !== document.scrollingElement ? container.scrollTop : 0;
    // Grapes adopts elements created in its host realm into the iframe, so
    // instanceof the iframe's HTMLElement incorrectly rejects real HTML nodes.
    for (const element of Array.from(group.children)) if (element.namespaceURI === 'http://www.w3.org/1999/xhtml' && element.hasAttribute('data-dc-id')) {
      const child = element as HTMLElement;
      const box = child.getBoundingClientRect();
      result[child.dataset.dcId!] = { x: (box.x - rect.x) / scaleX - (container?.clientLeft ?? 0) + scrollX, y: (box.y - rect.y) / scaleY - (container?.clientTop ?? 0) + scrollY, width: child.offsetWidth, height: child.offsetHeight, scaleX: child.offsetWidth ? box.width / scaleX / child.offsetWidth : 1, scaleY: child.offsetHeight ? box.height / scaleY / child.offsetHeight : 1 };
    }
  }
  return result;
}
