import { useEffect, useRef, useState } from 'react';
import type { ArtboardDocumentV1 } from '@designcanvas/core';
import { recordProjectionFrame } from '../annotations/rendered-frame.js';
export function VirtualArtboard({ name, url, activate, width = 800, height = 600, document }: { name: string; url: string; activate: () => void; width?: number | undefined; height?: number | undefined; document?: ArtboardDocumentV1 | undefined }) {
  const host = useRef<HTMLDivElement>(null); const [visible, setVisible] = useState(false);
  useEffect(() => {
    if (!host.current || typeof IntersectionObserver === 'undefined') return;
    const observer = new IntersectionObserver(entries => { setVisible(entries.some(entry => entry.isIntersecting)); }, { rootMargin: '300px' });
    observer.observe(host.current); return () => observer.disconnect();
  }, []);
  return <div ref={host} className="virtual-artboard" style={{ width, height }} role="button" tabIndex={0} aria-label={`Edit ${name}`} onClick={event => { event.stopPropagation(); activate(); }} onKeyDown={event => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); event.stopPropagation(); activate(); } }}>
    {visible && <iframe title={`Preview: ${name}`} src={url} sandbox="allow-same-origin" tabIndex={-1} onLoad={event => { if (document) recordProjectionFrame(event.currentTarget, document); }} />}
  </div>;
}
