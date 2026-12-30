import type { DrawingPart } from '@designcanvas/core';

export function paintPart(body: HTMLElement, part: DrawingPart, reset: boolean): Element[] {
  if (typeof part === 'string') {
    if (reset) body.replaceChildren();
    const first = body.childElementCount;
    body.insertAdjacentHTML('beforeend', part);
    return Array.from(body.children).slice(first);
  }
  const target = body.querySelector(`[data-dc-id="${CSS.escape(part.nodeId)}"]`);
  if (!target) return [];
  if ('remove' in part) {
    const focus = target.nextElementSibling ?? target.previousElementSibling ?? target.parentElement;
    target.remove();
    return focus ? [focus] : [];
  }
  if ('html' in part) {
    target.outerHTML = part.html;
    const replacement = body.querySelector(`[data-dc-id="${CSS.escape(part.nodeId)}"]`);
    return replacement ? [replacement] : [];
  }
  if (part.text !== undefined) target.textContent = part.text;
  if (part.css !== undefined) {
    if (part.css) target.setAttribute('style', part.css);
    else target.removeAttribute('style');
  }
  return [target];
}
