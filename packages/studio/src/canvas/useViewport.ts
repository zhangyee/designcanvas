import { useCallback, useLayoutEffect, useRef, useState } from 'react';
import type { Dispatch, PointerEventHandler, RefObject, SetStateAction } from 'react';
import type { CanvasTheme } from './CanvasToolbar.js';
import { zoomAt } from './viewport.js';
import type { CanvasTransform } from './viewport.js';
interface Preference extends CanvasTransform { theme: CanvasTheme }
const initial: CanvasTransform = { x: 60, y: 184, zoom: 1 };
export function viewportPreferenceKey(projectHash: string, taskId: string): string { return `dc-viewport:${projectHash}:${taskId}`; }
export function readViewportPreference(raw: string | null): Preference | undefined {
  try {
    const value = JSON.parse(raw ?? 'null') as Preference | null;
    if (!value || !Number.isFinite(value.x) || !Number.isFinite(value.y) || !Number.isFinite(value.zoom)) return;
    return { x: value.x, y: value.y, zoom: Math.min(8, Math.max(.1, value.zoom)), theme: ['dark', 'light', 'warm'].includes(value.theme) ? value.theme : 'dark' };
  } catch { return; }
}
/** UI-only preferences and source input kinetics; canonical writes never enter here. */
export function useViewport(host: RefObject<HTMLDivElement | null>, world: RefObject<HTMLDivElement | null>, key: string | undefined, onBackground: () => void, hand = false, commenting = false) {
  const current = useRef<CanvasTransform>({ ...initial }); const restored = useRef(false);
  const [revision, render] = useState(0); const themeRef = useRef<CanvasTheme>('dark');
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const save = useRef(() => {});
  const apply = useCallback(() => {
    const element = world.current; const value = current.current;
    if (element) { element.style.transform = `translate3d(${value.x}px, ${value.y}px, 0) scale(${value.zoom})`; element.style.setProperty('--dc-inv-zoom', String(1 / value.zoom)); }
    clearTimeout(timer.current); timer.current = setTimeout(() => save.current(), 200);
  }, [world]);
  const setView: Dispatch<SetStateAction<CanvasTransform>> = useCallback(update => {
    const before = current.current; current.current = typeof update === 'function' ? update(before) : update;
    apply(); if (before.zoom !== current.current.zoom) render(value => value + 1);
  }, [apply]);
  const setTheme = useCallback((theme: CanvasTheme) => { themeRef.current = theme; apply(); render(value => value + 1); }, [apply]);
  useLayoutEffect(() => {
    if (!key) return;
    restored.current = false; current.current = { ...initial }; themeRef.current = 'dark';
    try { const value = readViewportPreference(localStorage.getItem(key)); if (value) { current.current = { x: value.x, y: value.y, zoom: value.zoom }; themeRef.current = value.theme; restored.current = true; } } catch { /* storage may be denied */ }
    save.current = () => { try { localStorage.setItem(key, JSON.stringify({ ...current.current, theme: themeRef.current })); } catch { /* UI preference failures are harmless */ } };
    const flush = () => { clearTimeout(timer.current); save.current(); };
    apply(); render(value => value + 1); window.addEventListener('pagehide', flush);
    return () => { window.removeEventListener('pagehide', flush); flush(); save.current = () => {}; };
  }, [key, apply]);
  // React may rerender because the canonical document changed; retain the live view.
  useLayoutEffect(apply);
  const anchor = useRef<{ element: Element; top: number; clientY: number; ratio: number } | undefined>(undefined);
  useLayoutEffect(() => {
    const marker = anchor.current; anchor.current = undefined;
    if (!marker?.element.isConnected) return;
    const drift = marker.element.getBoundingClientRect().top - (marker.clientY + (marker.top - marker.clientY) * marker.ratio);
    if (Math.abs(drift) > .1) { current.current = { ...current.current, y: current.current.y - drift }; apply(); }
  }, [revision, apply]);
  const zoom = useCallback((clientX: number, clientY: number, nextZoom: number, frame?: HTMLIFrameElement) => {
    const element = host.current; if (!element) return;
    const rect = element.getBoundingClientRect(); const frameRect = frame?.getBoundingClientRect();
    const x = frame && frameRect ? frameRect.x + clientX * frameRect.width / Math.max(1, frame.clientWidth) : clientX;
    const y = frame && frameRect ? frameRect.y + clientY * frameRect.height / Math.max(1, frame.clientHeight) : clientY;
    const before = current.current; const next = zoomAt(before, { x: x - rect.x, y: y - rect.y }, nextZoom);
    const hit = frame ?? document.elementFromPoint(x, y); const marker = hit?.closest('[data-dc-artboard],[data-dc-section]');
    if (marker && next.zoom !== before.zoom) anchor.current = { element: marker, top: marker.getBoundingClientRect().top, clientY: y, ratio: next.zoom / before.zoom };
    setView(next);
  }, [host, setView]);
  useLayoutEffect(() => {
    const element = host.current; if (!element) return;
    let gestureOwner: EventTarget | null = null; let startScale = 1;
    const wheel = (event: WheelEvent, frame?: HTMLIFrameElement) => {
      event.preventDefault(); if (gestureOwner) return;
      // A fast trackpad swipe can emit any integer pixel delta, including 120.
      const notched = event.deltaMode !== WheelEvent.DOM_DELTA_PIXEL;
      if (notched || event.ctrlKey || event.metaKey) {
        const factor = Math.exp(notched ? -Math.sign(event.deltaY) * .18 : -event.deltaY * .01);
        zoom(event.clientX, event.clientY, current.current.zoom * factor, frame ?? (event.target instanceof HTMLIFrameElement ? event.target : undefined));
      } else setView(value => ({ ...value, x: value.x - event.deltaX, y: value.y - event.deltaY }));
    };
    const start = (event: Event) => { event.preventDefault(); gestureOwner = event.currentTarget; startScale = current.current.zoom; };
    const change = (event: Event, frame?: HTMLIFrameElement) => { event.preventDefault(); const gesture = event as Event & { scale: number; clientX: number; clientY: number }; if (gestureOwner === event.currentTarget && Number.isFinite(gesture.scale)) zoom(gesture.clientX, gesture.clientY, startScale * gesture.scale, frame); };
    const parentChange = (event: Event) => change(event);
    const end = (event: Event) => { event.preventDefault(); if (gestureOwner === event.currentTarget) gestureOwner = null; };
    element.addEventListener('wheel', wheel, { passive: false }); element.addEventListener('gesturestart', start, { passive: false }); element.addEventListener('gesturechange', parentChange, { passive: false }); element.addEventListener('gestureend', end, { passive: false });
    // GrapesJS forwards wheel events itself. Preview documents only receive
    // pointer input in comment mode, and their wheel events never bubble out.
    const selector = commenting ? 'iframe.gjs-frame, .virtual-artboard iframe' : 'iframe.gjs-frame';
    const frames = new Map<HTMLIFrameElement, { load: () => void; detach: () => void }>();
    const observeFrames = () => {
      for (const [frame, entry] of frames) if (!element.contains(frame)) { frame.removeEventListener('load', entry.load); entry.detach(); frames.delete(frame); }
      for (const frame of element.querySelectorAll<HTMLIFrameElement>(selector)) {
        if (frames.has(frame)) continue;
        let document: Document | null = null; let detach = () => {};
        const load = () => {
          let next: Document | null; try { next = frame.contentDocument; } catch { return; }
          if (!next || next === document) return; detach(); document = next;
          const frameWheel = (event: WheelEvent) => wheel(event, frame);
          if (frame.closest('.virtual-artboard')) next.addEventListener('wheel', frameWheel, { passive: false });
          const frameChange = (event: Event) => change(event, frame);
          next.addEventListener('gesturestart', start, { passive: false }); next.addEventListener('gesturechange', frameChange, { passive: false }); next.addEventListener('gestureend', end, { passive: false });
          detach = () => {
            if (gestureOwner === next) gestureOwner = null;
            next.removeEventListener('wheel', frameWheel);
            next.removeEventListener('gesturestart', start);
            next.removeEventListener('gesturechange', frameChange);
            next.removeEventListener('gestureend', end);
          };
        };
        frames.set(frame, { load, detach: () => detach() }); frame.addEventListener('load', load); load();
      }
    };
    const observer = new MutationObserver(observeFrames); observer.observe(element, { childList: true, subtree: true }); observeFrames();
    return () => { observer.disconnect(); for (const [frame, entry] of frames) { frame.removeEventListener('load', entry.load); entry.detach(); } element.removeEventListener('wheel', wheel); element.removeEventListener('gesturestart', start); element.removeEventListener('gesturechange', parentChange); element.removeEventListener('gestureend', end); };
  }, [host, zoom, setView, commenting]);
  const pointers = useRef(new Map<number, { x: number; y: number }>()); const drag = useRef<{ x: number; y: number } | undefined>(undefined);
  const backgroundClick = useRef<{ id: number; x: number; y: number } | undefined>(undefined);
  const pinch = useRef<{ distance: number; center: { x: number; y: number }; view: CanvasTransform } | undefined>(undefined);
  const point = (x: number, y: number) => { const rect = host.current!.getBoundingClientRect(); return { x: x - rect.x, y: y - rect.y }; };
  const onPointerDown: PointerEventHandler<HTMLDivElement> = event => {
    const target = event.target as Element;
    if (event.button !== 1 && (event.button !== 0 || (!hand && target.closest('[data-dc-artboard],[data-canvas-item],.dc-placement-surface,[data-dc-section],input,button,textarea,select,a,[role=dialog],[role=menu],[contenteditable=true],.dc-editable')))) return;
    event.stopPropagation();
    event.preventDefault();
    if (!hand && event.button === 0 && event.pointerType !== 'touch') {
      // preventDefault owns panning, so perform the native blur explicitly
      // before a click can remove the dock and its uncommitted property draft.
      const active = host.current?.ownerDocument.activeElement; if (active instanceof HTMLElement) active.blur();
      backgroundClick.current = { id: event.pointerId, x: event.clientX, y: event.clientY };
    } else backgroundClick.current = undefined;
    event.currentTarget.setPointerCapture(event.pointerId);
    pointers.current.set(event.pointerId, point(event.clientX, event.clientY)); drag.current = { x: event.clientX - current.current.x, y: event.clientY - current.current.y };
    if (pointers.current.size === 2) { backgroundClick.current = undefined; const [a, b] = [...pointers.current.values()] as [{ x: number; y: number }, { x: number; y: number }]; pinch.current = { distance: Math.hypot(a.x - b.x, a.y - b.y), center: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }, view: current.current }; }
  };
  const onPointerMove: PointerEventHandler<HTMLDivElement> = event => {
    const click = backgroundClick.current;
    if (click?.id === event.pointerId && Math.hypot(event.clientX - click.x, event.clientY - click.y) > 4) backgroundClick.current = undefined;
    if (!pointers.current.has(event.pointerId)) return; pointers.current.set(event.pointerId, point(event.clientX, event.clientY));
    if (pinch.current && pointers.current.size === 2) { const [a, b] = [...pointers.current.values()] as [{ x: number; y: number }, { x: number; y: number }]; const start = pinch.current; const next = zoomAt(start.view, start.center, start.view.zoom * Math.hypot(a.x - b.x, a.y - b.y) / Math.max(1, start.distance)); setView({ ...next, x: next.x + (a.x + b.x) / 2 - start.center.x, y: next.y + (a.y + b.y) / 2 - start.center.y }); }
    else if (drag.current) setView(value => ({ ...value, x: event.clientX - drag.current!.x, y: event.clientY - drag.current!.y }));
  };
  const onPointerUp: PointerEventHandler<HTMLDivElement> = event => {
    const click = backgroundClick.current; backgroundClick.current = undefined;
    pointers.current.delete(event.pointerId); drag.current = undefined; pinch.current = undefined;
    if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
    if (click?.id === event.pointerId && event.type !== 'pointercancel' && !hand) onBackground();
  };
  return { view: current.current, current, setView, theme: themeRef.current, setTheme, restored, zoom, pointerHandlers: { onPointerDown, onPointerMove, onPointerUp, onPointerCancel: onPointerUp } };
}
