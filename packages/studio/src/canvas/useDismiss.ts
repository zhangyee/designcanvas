import { useEffect } from 'react';
import type { RefObject } from 'react';
export function useDismiss(open: boolean, container: RefObject<HTMLElement | null>, invoker: RefObject<HTMLElement | null>, close: () => void) {
  useEffect(() => {
    if (!open) return;
    const key = (event: KeyboardEvent) => { if (event.key === 'Escape' && !event.defaultPrevented) { event.preventDefault(); event.stopImmediatePropagation(); close(); invoker.current?.focus(); } };
    const outside = (event: PointerEvent) => { if (event.target instanceof Node && !container.current?.contains(event.target) && !invoker.current?.contains(event.target)) close(); };
    // React draft/modal handlers run before document bubbling; the dock's
    // window listener runs afterwards and observes preventDefault.
    const focus = (event: FocusEvent) => { if (event.target instanceof Element && event.target.closest('[aria-modal=true]') && !container.current?.contains(event.target)) close(); };
    document.addEventListener('keydown', key); document.addEventListener('focusin', focus); window.addEventListener('pointerdown', outside, true);
    return () => { document.removeEventListener('keydown', key); document.removeEventListener('focusin', focus); window.removeEventListener('pointerdown', outside, true); };
  }, [open, close]);
}
