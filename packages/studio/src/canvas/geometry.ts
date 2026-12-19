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
const htmlNamespace = 'http://www.w3.org/1999/xhtml';
const svgNamespace = 'http://www.w3.org/2000/svg';
const isOuterSvg = (element: Element) => element.namespaceURI === svgNamespace && element.localName === 'svg' && element.parentElement?.namespaceURI === htmlNamespace;
const pixels = (value: string) => Number.parseFloat(value) || 0;

function absoluteContainingBlock(element: Element) {
  const document = element.ownerDocument;
  const view = document.defaultView!;
  let container = element.parentElement;
  while (container) {
    const style = view.getComputedStyle(container);
    if (style.position !== 'static' || style.transform !== 'none' || style.perspective !== 'none' || style.filter !== 'none' || /layout|paint|strict|content/.test(style.contain)) break;
    container = container.parentElement;
  }
  // Use the initial containing block when no ancestor anchors absolute positioning.
  const rect = container?.getBoundingClientRect() ?? { x: -view.scrollX, y: -view.scrollY };
  const scaleX = container?.offsetWidth ? container.getBoundingClientRect().width / container.offsetWidth : 1;
  const scaleY = container?.offsetHeight ? container.getBoundingClientRect().height / container.offsetHeight : 1;
  const scrollX = container && container !== document.scrollingElement ? container.scrollLeft : 0;
  const scrollY = container && container !== document.scrollingElement ? container.scrollTop : 0;
  return {
    scaleX,
    scaleY,
    position: (box: DOMRectReadOnly) => ({
      x: (box.x - rect.x) / scaleX - (container?.clientLeft ?? 0) + scrollX,
      y: (box.y - rect.y) / scaleY - (container?.clientTop ?? 0) + scrollY,
    }),
  };
}

export function measureDragOrigin(element: HTMLElement | SVGElement): { x: number; y: number } | undefined {
  const style = element.ownerDocument.defaultView!.getComputedStyle(element);
  if ('offsetLeft' in element) return { x: element.offsetLeft - pixels(style.marginLeft), y: element.offsetTop - pixels(style.marginTop) };
  if (!isOuterSvg(element)) return undefined;
  const left = Number.parseFloat(style.left);
  const top = Number.parseFloat(style.top);
  if (style.position === 'absolute' && Number.isFinite(left) && Number.isFinite(top)) return { x: left, y: top };
  const originalStyle = element.getAttribute('style');
  try {
    // Avoid capturing a transform in the layout origin while keeping it on the layer.
    for (const property of ['transform', 'translate', 'rotate', 'scale']) element.style.setProperty(property, 'none', 'important');
    const { x, y } = absoluteContainingBlock(element).position(element.getBoundingClientRect());
    return { x: x - pixels(style.marginLeft), y: y - pixels(style.marginTop) };
  } finally {
    if (originalStyle === null) element.removeAttribute('style');
    else element.setAttribute('style', originalStyle);
  }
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
    const { scaleX, scaleY, position } = absoluteContainingBlock(group);
    // Grapes adopts elements created in its host realm into the iframe, so
    // instanceof the iframe's HTMLElement incorrectly rejects real HTML nodes.
    for (const element of Array.from(group.children)) {
      const id = element.getAttribute('data-dc-id');
      const html = element.namespaceURI === htmlNamespace ? element as HTMLElement : undefined;
      if (id === null || (!html && !isOuterSvg(element))) continue;
      const box = element.getBoundingClientRect();
      let width = html?.offsetWidth ?? element.clientWidth;
      let height = html?.offsetHeight ?? element.clientHeight;
      if (!html) {
        const style = document.defaultView!.getComputedStyle(element);
        width += pixels(style.borderLeftWidth) + pixels(style.borderRightWidth);
        height += pixels(style.borderTopWidth) + pixels(style.borderBottomWidth);
      }
      result[id] = { ...position(box), width, height, scaleX: width ? box.width / scaleX / width : 1, scaleY: height ? box.height / scaleY / height : 1 };
    }
  }
  return result;
}
