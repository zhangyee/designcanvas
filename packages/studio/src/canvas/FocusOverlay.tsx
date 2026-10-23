import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { StudioState, StudioStore } from '../state/studio-store.js';
import { recordProjectionFrame, renderedFrame } from '../annotations/rendered-frame.js';
import { sectionLayouts } from './sections.js';
import { Icon } from './Icons.js';
import './focus.css';

/** A parent-owned, passive projection. Opening or navigating never activates an editor. */
export function FocusOverlay({ store, state, focusedId, onFocus, onClose, onRoot }: {
  store: StudioStore; state: StudioState; focusedId: string; onFocus: (id: string) => void; onClose: () => void; onRoot: (root: HTMLDivElement | null) => void;
}) {
  const root = useRef<HTMLDivElement | null>(null); const close = useRef<HTMLButtonElement>(null); const sectionButton = useRef<HTMLButtonElement>(null);
  const [viewport, setViewport] = useState({ width: window.innerWidth, height: window.innerHeight });
  const [menu, setMenu] = useState(false); const [loaded, setLoaded] = useState(''); const [failed, setFailed] = useState('');
  const sections = sectionLayouts(state.manifest, state.artboards);
  const section = sections.find(section => section.boards.some(board => board.id === focusedId));
  const active = state.artboards[focusedId]; const peers = section?.boards ?? []; const index = peers.findIndex(board => board.id === focusedId);
  const version = `${focusedId}:${active?.artboardRevision}:${active?.taskRevision}:${state.projectionVersions[focusedId] ?? 0}`;
  const revision = state.manifest?.taskRevision ?? 0;
  const [failedRevision, setFailedRevision] = useState<number | undefined>(() => state.error ? revision : undefined);
  // Refresh errors can outlive a successful later snapshot in StudioStore.
  // Keep the failed snapshot closed even if the connection reopens; only a
  // newer canonical revision (or cleared error) releases the passive preview.
  useLayoutEffect(() => { if (!state.error) setFailedRevision(undefined); else if (state.status === 'offline') setFailedRevision(revision); }, [state.error, state.status, revision]);
  const unavailable = !!state.error && (state.status === 'offline' || (failedRevision !== undefined && revision <= failedRevision));
  useLayoutEffect(() => { if (state.pending || unavailable) setLoaded(''); }, [state.pending, unavailable]);
  const ready = !!active && loaded === version && !state.pending && !unavailable;
  useEffect(() => { if (!section) { const first = sections[0]?.boards[0]; if (first) onFocus(first.id); else onClose(); } }, [state.manifest, focusedId]);
  useLayoutEffect(() => { onRoot(root.current); close.current?.focus(); return () => onRoot(null); }, [onRoot]);
  useEffect(() => {
    const resize = () => setViewport({ width: window.innerWidth, height: window.innerHeight });
    const prevent = (event: WheelEvent) => event.preventDefault(); const element = root.current;
    window.addEventListener('resize', resize); element?.addEventListener('wheel', prevent, { passive: false });
    return () => { window.removeEventListener('resize', resize); element?.removeEventListener('wheel', prevent); };
  }, []);
  const go = (delta: number) => { const next = peers[(index + delta + peers.length) % peers.length]; if (next) onFocus(next.id); };
  const goSection = (delta: number) => { if (sections.length < 2) return; const next = sections[(sections.indexOf(section!) + delta + sections.length) % sections.length]?.boards[0]; if (next) onFocus(next.id); };
  // Exact source fit at ordinary sizes; retain the 44px controls on tiny screens.
  const width = active?.width ?? 800; const height = active?.height ?? 600;
  const scale = Math.max(.1, Math.min((viewport.width - 200) / width, (viewport.height - 260) / height, 2));
  const stop = (event: React.MouseEvent) => event.stopPropagation();
  return createPortal(<div ref={root} className="dc-focus-overlay" role="dialog" aria-modal="true" aria-label="Artboard focus preview" onClick={event => { event.stopPropagation(); onClose(); }} onPointerDown={event => { if (!(event.target as Element).closest('.dc-focus-section')) setMenu(false); }} onKeyDown={event => {
    if (event.defaultPrevented) return;
    if (event.key === 'Tab') {
      const controls = [...(root.current?.querySelectorAll<HTMLElement>('button:not([disabled]),input,select,textarea,[tabindex="0"]') ?? [])];
      const current = controls.indexOf(document.activeElement as HTMLElement); const next = event.shiftKey ? (current <= 0 ? controls.length - 1 : current - 1) : (current + 1) % controls.length;
      event.preventDefault(); event.stopPropagation(); controls[next]?.focus(); return;
    }
    if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); if (menu) { setMenu(false); sectionButton.current?.focus(); } else onClose(); return; }
    if ((event.target as Element).closest('input,textarea,select,[contenteditable=true]')) return;
    if (menu) {
      if (['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End'].includes(event.key)) {
        event.preventDefault(); event.stopPropagation(); const items = [...(root.current?.querySelectorAll<HTMLElement>('[role=menuitem]') ?? [])]; const current = items.indexOf(document.activeElement as HTMLElement);
        const next = event.key === 'Home' ? 0 : event.key === 'End' ? items.length - 1 : (current + (event.key === 'ArrowUp' || event.key === 'ArrowLeft' ? -1 : 1) + items.length) % items.length; items[next]?.focus();
      }
      return;
    }
    if (['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(event.key)) { event.preventDefault(); event.stopPropagation(); if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') go(event.key === 'ArrowLeft' ? -1 : 1); else goSection(event.key === 'ArrowUp' ? -1 : 1); }
  }}>
    <header className="dc-focus-header" onClick={stop}>
      <div className="dc-focus-section">
        <button ref={sectionButton} className="dc-focus-section-trigger" aria-label="Focus section" aria-haspopup="menu" aria-expanded={menu} onClick={() => setMenu(value => !value)}><span className="dc-focus-title">{section?.title ?? 'Design preview'}<Icon name="down" /></span>{section?.subtitle && <span className="dc-focus-subtitle">{section.subtitle}</span>}</button>
        {menu && <div role="menu" aria-label="Focus sections" className="dc-focus-section-menu">{sections.map(item => <button key={item.id} role="menuitem" aria-current={item.id === section?.id ? 'true' : undefined} onClick={() => { const first = item.boards[0]; if (first) onFocus(first.id); setMenu(false); sectionButton.current?.focus(); }}>{item.title}</button>)}</div>}
      </div>
      <button ref={close} className="dc-focus-close" aria-label="Close focus preview" onClick={onClose}><Icon name="close" /></button>
    </header>
    <div className="dc-focus-center">
      <div className="dc-focus-card-slot" onClick={stop} style={{ width: width * scale, height: height * scale }}>
        {active && !state.pending && !unavailable && <div data-dc-artboard={active.id} className="dc-focus-card virtual-artboard" style={{ width, height, transform: `scale(${scale})`, visibility: ready ? 'visible' : 'hidden' }}>
          <iframe key={version} title={`Focus preview: ${active.name}`} src={`${store.client.projectionUrl(active.id)}?revision=${state.projectionVersions[active.id] ?? active.artboardRevision}`} sandbox="allow-same-origin" tabIndex={-1} onLoad={event => { recordProjectionFrame(event.currentTarget, active); if (renderedFrame(event.currentTarget, active)) { setLoaded(version); setFailed(''); } else setFailed(version); }} onError={() => setFailed(version)} />
        </div>}
        {!ready && <p className="dc-focus-message" role={failed === version || unavailable ? 'alert' : 'status'}>{failed === version || unavailable ? 'Preview unavailable. Waiting for the current design.' : 'Loading preview…'}</p>}
      </div>
      <div className="dc-focus-label" onClick={stop}>{active?.name ?? 'Loading artboard…'}<span>{index + 1} / {peers.length}</span></div>
    </div>
    {(['left', 'right'] as const).map(direction => <button key={direction} className={`dc-focus-arrow dc-focus-${direction}`} aria-label={direction === 'left' ? 'Previous artboard' : 'Next artboard'} onClick={event => { event.stopPropagation(); go(direction === 'left' ? -1 : 1); }}><svg aria-hidden="true" width="18" height="18" viewBox="0 0 18 18" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round"><path d={direction === 'left' ? 'M11 3L5 9l6 6' : 'M7 3l6 6-6 6'} /></svg></button>)}
    <div className="dc-focus-dots" onClick={stop}>{peers.map((peer, i) => <button key={peer.id} aria-label={`Preview artboard ${i + 1}`} aria-current={i === index ? 'true' : undefined} onClick={() => onFocus(peer.id)} />)}</div>
  </div>, document.body);
}
