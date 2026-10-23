import { useEffect } from 'react';
import type { RefObject } from 'react';
export function useDismiss(open: boolean, container: RefObject<HTMLElement | null>, invoker: RefObject<HTMLElement | null>, close: () => void) {
  useEffect(() => {
    if (!open) return;
    const key = (event: KeyboardEvent) => { if (event.key === 'Escape' && !(event.target instanceof Element && event.target.closest('[contenteditable=true]'))) { event.preventDefault(); event.stopImmediatePropagation(); close(); invoker.current?.focus(); } };
    const outside = (event: PointerEvent) => { if (event.target instanceof Node && !container.current?.contains(event.target) && !invoker.current?.contains(event.target)) close(); };
    window.addEventListener('keydown', key, true); window.addEventListener('pointerdown', outside, true);
    return () => { window.removeEventListener('keydown', key, true); window.removeEventListener('pointerdown', outside, true); };
  }, [open, close]);
}
