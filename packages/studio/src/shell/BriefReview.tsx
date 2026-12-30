import { useEffect, useRef } from 'react';
import type { BriefV1, BriefVersion } from '@designcanvas/core';
export function BriefReview({ brief, version, onClose }: { brief?: BriefV1 | undefined; version?: BriefVersion | undefined; onClose: () => void }) {
  const close = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    const invoker = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    close.current?.focus();
    return () => { if (invoker?.isConnected) invoker.focus(); };
  }, []);
  const lists = brief ? [
    ['Design system', brief.designSystem], ['Assets', brief.assets], ['Preserve', brief.preserve],
    ['May change', brief.mayChange], ['Content assumptions', brief.contentAssumptions],
    ['Navigation', brief.navigation.map(link => `${link.from} → ${link.to}`)],
    ['Missing assets', brief.missingAssets.map(asset => `${asset.purpose} · ${asset.handling}`)],
  ] as const : [];
  return <div className="brief-review-backdrop"><section className="brief-review" role="dialog" aria-modal="true" aria-label="Design brief" onKeyDown={event => {
    // This read-only review has one interactive element: Close.
    if (event.key === 'Tab') { event.preventDefault(); close.current?.focus(); }
    if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); onClose(); }
  }}>
    <header><h1>Design brief{version && version.status !== 'unassigned' ? ` · ${version.version}` : ''}</h1><button ref={close} aria-label="Close brief" onClick={onClose}>×</button></header>
    <p className="brief-confirmation">{version?.status === 'stale' ? 'Review required for the next version' : brief?.confirmed ? 'Confirmed brief' : 'Awaiting confirmation'}</p>
    {brief ? <>
      <h2>{brief.goal}</h2><p>{brief.audience} · {brief.designType} · {brief.target.width} × {brief.target.height}{brief.target.device ? ` · ${brief.target.device}` : ''}</p>
      <h2>Artboards</h2><ul>{brief.artboards.map((board, index) => <li key={index}>{board.name} · {board.semanticSlot} · {board.width} × {board.height}</li>)}</ul>
      {lists.filter(([, items]) => items.length).map(([title, items]) => <section key={title}><h2>{title}</h2><ul>{items.map((item, index) => <li key={index}>{item}</li>)}</ul></section>)}
    </> : <p>No design brief has been saved yet.</p>}
    <p>Return to your agent conversation to review or confirm this brief. This view does not change confirmation.</p>
  </section></div>;
}
