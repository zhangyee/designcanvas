import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { ArtboardDocumentV1 } from '@designcanvas/core';
import type { Drawing, StudioStore } from '../state/studio-store.js';
import { renderedFrame } from '../annotations/rendered-frame.js';
import { DrawingPlan, remainingRegions } from './DrawingPlan.js';
import { paintPart } from './drawing-parts.js';
import { revealBlock, type Reveal } from './drawing-reveal.js';
import './drawing.css';

function potentiallyVisible(element: Element) {
  if (typeof element.checkVisibility === 'function') {
    return element.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true });
  }
  const view = element.ownerDocument.defaultView;
  if (!view || !element.getClientRects().length || view.getComputedStyle(element).visibility !== 'visible') return false;
  for (let ancestor: Element | null = element; ancestor; ancestor = ancestor.parentElement) {
    const style = view.getComputedStyle(ancestor);
    if (style.opacity === '0' || style.contentVisibility === 'hidden') return false;
  }
  return true;
}

function visible(sheet: HTMLIFrameElement, element: Element) {
  if (!sheet.isConnected || document.visibilityState !== 'visible' || !potentiallyVisible(element)) return false;
  const rect = sheet.getBoundingClientRect();
  const sx = rect.width / sheet.clientWidth, sy = rect.height / sheet.clientHeight;
  const target = element.getBoundingClientRect();
  const left = Math.max(0, rect.left, rect.left + target.left * sx);
  const right = Math.min(innerWidth, rect.right, rect.left + target.right * sx);
  const top = Math.max(0, rect.top, rect.top + target.top * sy);
  const bottom = Math.min(innerHeight, rect.bottom, rect.top + target.bottom * sy);
  return right > left && bottom > top && document.elementFromPoint((left + right) / 2, (top + bottom) / 2) === sheet.parentElement;
}

function moveCursor(sheet: HTMLIFrameElement, cursor: HTMLElement, x: number, y: number) {
  const zoom = sheet.getBoundingClientRect().width / sheet.clientWidth;
  if (!zoom || !Number.isFinite(zoom)) return;
  const left = Math.max(7, Math.min(sheet.clientWidth * zoom - 30, x * zoom));
  const top = Math.max(7, Math.min(sheet.clientHeight * zoom - 30, y * zoom));
  cursor.dataset.left = String(left + 88 > sheet.clientWidth * zoom);
  cursor.dataset.above = String(top + 48 > sheet.clientHeight * zoom);
  cursor.style.left = left / zoom + 'px';
  cursor.style.top = top / zoom + 'px';
  cursor.hidden = false;
}

function locateFlash(element: Element, flash: HTMLElement) {
  const rect = element.getBoundingClientRect();
  Object.assign(flash.style, { left: rect.left + 'px', top: rect.top + 'px', width: rect.width + 'px', height: rect.height + 'px' });
}

export function DrawingLayer({ drawing, store, board, zoom }: { drawing: Drawing; store: StudioStore; board: ArtboardDocumentV1 | undefined; zoom: number }) {
  const initialCount = useRef(drawing.parts.length);
  const focus = useRef<Element | null>(null);
  const active = useRef<Reveal | undefined>(undefined);
  const [painted, setPainted] = useState(drawing.parts.length);
  const [resting, setResting] = useState(true);
  const remaining = remainingRegions(drawing.regions, painted);
  const next = remaining[0];
  const [doc, setDoc] = useState<Document>();
  const frame = useRef<HTMLIFrameElement>(null);
  const cursor = useRef<HTMLDivElement>(null);
  const flash = useRef<HTMLDivElement>(null);
  const pump = useRef<(() => void) | undefined>(undefined);
  const latest = useRef(drawing);
  const { drawingId, artboardId, artboardRevision, committedRevision } = drawing;
  useLayoutEffect(() => { latest.current = drawing; pump.current?.(); }, [drawing]);
  useLayoutEffect(() => {
    const sheet = frame.current, pointer = cursor.current, outline = flash.current;
    if (!doc || !sheet || !pointer || !outline) return;
    const motion = matchMedia('(prefers-reduced-motion: reduce)');
    const frames = new Set<number>();
    const afterFrame = (callback: () => void) => {
      const id = requestAnimationFrame(() => { frames.delete(id); callback(); });
      frames.add(id);
    };
    const body = doc.body;
    let count = Number(body.dataset.drawn ?? 0);
    let focusPart = 0;
    const paint = (end: number) => {
      const { parts, mode } = latest.current;
      const painted = new Map<Element, number>();
      while (count < end) {
        const roots = paintPart(body, parts[count]!, mode === 'redesign' && count === 0);
        count++;
        roots.forEach(element => painted.set(element, count));
      }
      body.dataset.drawn = String(count);
      const roots = [...painted.keys()].filter(element => element.isConnected);
      focus.current = roots.at(-1) ?? null;
      focusPart = focus.current ? painted.get(focus.current)! : 0;
      return { roots, painted };
    };
    let lastArrival = performance.now(), cadence = 4600;
    const acknowledged = new Set<number>();
    const receipt = (target: Element, index: number) => {
      if (!index || acknowledged.has(index)) return;
      afterFrame(() => afterFrame(() => {
        if (acknowledged.has(index) || !visible(sheet, target)) return;
        acknowledged.add(index);
        void store.client.drawingSeen(drawingId, index).catch(() => { acknowledged.delete(index); });
      }));
    };
    const tick = () => {
      const { parts, saving } = latest.current;
      const pending = parts.length - count;
      const instant = motion.matches || document.hidden;
      if (active.current) {
        if (!instant) {
          if (pending || saving) active.current.hurry(pending ? 160 : 520);
          return;
        }
        active.current.cancel();
        active.current = undefined;
        if (focus.current) receipt(focus.current, focusPart);
        setPainted(count);
        setResting(true);
      }
      if (pending <= 0) return;
      const now = performance.now();
      if (count) cadence = cadence * .4 + Math.min(7000, now - lastArrival) * .6;
      lastArrival = now;
      const { roots, painted } = paint(parts.length);
      const last = focus.current;
      if (last && !instant) {
        const origin = { x: parseFloat(pointer.style.left) || 0, y: parseFloat(pointer.style.top) || 0 };
        const index = count;
        outline.getAnimations().forEach(animation => animation.cancel());
        locateFlash(last, outline);
        const part = parts[count - 1]!;
        const done = () => {
          active.current = undefined;
          setPainted(index);
          setResting(true);
          tick();
        };
        if (typeof part !== 'string' && !('html' in part)) {
          const rect = last.getBoundingClientRect();
          moveCursor(sheet, pointer, rect.right - 6, rect.bottom - 6);
          const pulse = outline.animate([{ opacity: 0 }, { opacity: 1, offset: .25 }, { opacity: 0 }], { duration: 850 });
          pulse.onfinish = done;
          active.current = {
            cancel: () => { pulse.onfinish = null; pulse.cancel(); },
            hurry: ms => pulse.updatePlaybackRate(Math.max(pulse.playbackRate, 850 / ms)),
          };
          receipt(last, focusPart);
        } else {
          active.current = revealBlock(roots, origin, cadence,
            point => moveCursor(sheet, pointer, point.x, point.y),
            target => {
              let partIndex = 0;
              for (let element: Element | null = target; element; element = element.parentElement) {
                partIndex = Math.max(partIndex, painted.get(element) ?? 0);
              }
              receipt(target, partIndex);
            },
            () => {
              if (!latest.current.saving && latest.current.parts.length === index) {
                outline.animate([{ opacity: .35 }, { opacity: 0 }], { duration: 300, easing: 'ease-out' });
              }
              done();
            });
        }
        if (active.current) {
          setResting(false);
          if (saving || pending > 1) active.current.hurry(saving ? 520 : 720);
          return;
        }
      }
      setPainted(count);
      setResting(true);
      if (last) receipt(last, focusPart);
    };
    pump.current = tick;
    if (!count && initialCount.current) {
      paint(initialCount.current);
      if (focus.current) receipt(focus.current, focusPart);
    }
    setPainted(count);
    tick();
    motion.addEventListener('change', tick);
    document.addEventListener('visibilitychange', tick);
    return () => {
      pump.current = undefined;
      active.current?.cancel();
      active.current = undefined;
      frames.forEach(cancelAnimationFrame);
      motion.removeEventListener('change', tick);
      document.removeEventListener('visibilitychange', tick);
    };
  }, [doc, drawingId, store]);
  useLayoutEffect(() => {
    const sheet = frame.current, pointer = cursor.current, outline = flash.current;
    if (!sheet || !pointer || !outline || active.current) return;
    const last = focus.current;
    if (next) {
      moveCursor(sheet, pointer, next.x + next.width * .17, next.y + next.height * .32);
    } else if (painted && last) {
      const rect = last.getBoundingClientRect();
      moveCursor(sheet, pointer, rect.right - 6, rect.bottom - 6);
    } else {
      moveCursor(sheet, pointer, sheet.clientWidth * .22, sheet.clientHeight * .26);
    }
  }, [doc, zoom, painted, resting, next?.x, next?.y, next?.width, next?.height]);
  useEffect(() => {
    if (!committedRevision) return;
    const release = () => store.releaseDrawing(drawingId);
    const timeout = window.setTimeout(release, 4000);
    let raf = 0;
    const check = () => {
      const original = frame.current?.closest('.dc-card')?.querySelector<HTMLIFrameElement>('.gjs-frame, .virtual-artboard iframe');
      if (!active.current && board && board.taskRevision >= committedRevision && original && renderedFrame(original, board)) {
        raf = requestAnimationFrame(release);
      } else raf = requestAnimationFrame(check);
    };
    raf = requestAnimationFrame(check);
    return () => { clearTimeout(timeout); cancelAnimationFrame(raf); };
  }, [store, board, drawingId, committedRevision]);
  return <div className="drawing-layer" data-mode={drawing.mode} data-saving={drawing.saving} onClick={event => event.stopPropagation()}>
    <iframe ref={frame} sandbox="allow-same-origin" title="Live drawing" tabIndex={-1} style={{ opacity: doc ? 1 : 0 }}
      src={`${store.client.projectionUrl(artboardId)}?revision=${artboardRevision}`}
      onLoad={event => {
        const content = event.currentTarget.contentDocument;
        const data = content?.body.dataset;
        if (data?.dcArtboardId === artboardId && data.dcArtboardRevision === String(artboardRevision)) setDoc(content!);
      }} />
    <DrawingPlan remaining={remaining} />
    <div className="drawing-flash" ref={flash} aria-hidden="true" />
    <div className={resting ? 'drawing-cursor idle' : 'drawing-cursor'} ref={cursor} hidden aria-hidden="true">
      <div className="drawing-tip" key={painted}>
        <svg viewBox="0 0 24 24" width="24" height="24"><path strokeLinejoin="round" fill="currentColor" stroke="white" strokeWidth="1.6" d="M2 2L22 10L13 13L10 22Z"/></svg>
        <span>Codex</span>
      </div>
    </div>
  </div>;
}
