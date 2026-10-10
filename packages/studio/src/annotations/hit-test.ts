export interface Region { x: number; y: number; width: number; height: number }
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
