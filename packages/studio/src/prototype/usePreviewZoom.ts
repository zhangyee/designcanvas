import { useLayoutEffect, useRef, useState } from 'react';

const maxZoom = 4;
type Point = { x: number; y: number };

export function usePreviewZoom(width: number, height: number, boardId: string | undefined) {
  const viewport = useRef<HTMLDivElement>(null);
  const [fit, setFit] = useState(1);
  const [manual, setManual] = useState<number>();
  const zoom = manual ?? fit;
  const minZoom = Math.min(.1, fit);
  const anchor = useRef<{ x: number; y: number; client: Point } | undefined>(undefined);

  useLayoutEffect(() => {
    const host = viewport.current;
    if (!host) return;
    const measure = () => {
      if (host.clientWidth && host.clientHeight) setFit(Math.min(1, host.clientWidth / width, host.clientHeight / height));
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(host);
    return () => observer.disconnect();
  }, [width, height]);

  const reset = () => {
    anchor.current = undefined;
    setManual(undefined);
  };
  useLayoutEffect(reset, [boardId]);
  useLayoutEffect(() => {
    const host = viewport.current;
    const point = anchor.current;
    anchor.current = undefined;
    if (!host || !point) return;
    host.scrollLeft = point.x * zoom - point.client.x;
    host.scrollTop = point.y * zoom - point.client.y;
  }, [zoom]);

  const scale = (factor: number, pointer?: Point) => {
    const host = viewport.current;
    if (!host) return;
    const client = pointer ?? { x: host.clientWidth / 2, y: host.clientHeight / 2 };
    const next = Math.min(maxZoom, Math.max(minZoom, zoom * factor));
    if (zoom === next) { setManual(next); return; }
    anchor.current = {
      x: (client.x + host.scrollLeft - Math.max(0, (host.clientWidth - width * zoom) / 2)) / zoom,
      y: (client.y + host.scrollTop - Math.max(0, (host.clientHeight - height * zoom) / 2)) / zoom,
      client,
    };
    setManual(next);
  };
  const latest = useRef({ zoom, scale });
  latest.current = { zoom, scale };

  const attachZoom = (target: HTMLDivElement | Document, frame?: HTMLIFrameElement) => {
    let gestureStart: number | undefined;
    const atPointer = (factor: number, event: { clientX: number; clientY: number }) => {
      const bounds = viewport.current?.getBoundingClientRect();
      if (!bounds || !Number.isFinite(factor)) return;
      const rect = frame?.getBoundingClientRect();
      const x = rect && frame ? rect.left + event.clientX * rect.width / frame.clientWidth : event.clientX;
      const y = rect && frame ? rect.top + event.clientY * rect.height / frame.clientHeight : event.clientY;
      latest.current.scale(factor, { x: x - bounds.left, y: y - bounds.top });
    };
    const wheel = (event: Event) => {
      const input = event as WheelEvent;
      if (!(input.ctrlKey || input.metaKey)) return;
      input.preventDefault();
      if (gestureStart !== undefined) return;
      const delta = input.deltaMode ? Math.sign(input.deltaY) * 18 : Math.max(-25, Math.min(25, input.deltaY));
      atPointer(Math.exp(-delta * .01), input);
    };
    const start = (event: Event) => { event.preventDefault(); gestureStart = latest.current.zoom; };
    const change = (event: Event) => {
      event.preventDefault();
      const gesture = event as Event & { scale: number; clientX: number; clientY: number };
      if (gestureStart !== undefined) atPointer(gesture.scale * gestureStart / latest.current.zoom, gesture);
    };
    const end = (event: Event) => { event.preventDefault(); gestureStart = undefined; };
    const listeners = { wheel, gesturestart: start, gesturechange: change, gestureend: end };
    for (const [name, handler] of Object.entries(listeners)) target.addEventListener(name, handler, { passive: false });
    return () => {
      for (const [name, handler] of Object.entries(listeners)) target.removeEventListener(name, handler);
    };
  };
  useLayoutEffect(() => {
    if (viewport.current) return attachZoom(viewport.current);
  }, []);
  return { viewport, zoom, fitting: manual === undefined, reset, scale, attachZoom, minZoom, maxZoom };
}
