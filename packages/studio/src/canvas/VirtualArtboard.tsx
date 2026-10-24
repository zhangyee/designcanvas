import { useContext, useEffect, useRef, useState } from 'react';
import type { ArtboardDocumentV1 } from '@designcanvas/core';
import { recordProjectionFrame } from '../annotations/rendered-frame.js';
import { CommentTargets } from '../comments/CommentMode.js';
import { attachCommentTargets } from '../comments/attach-comment-targets.js';
export function VirtualArtboard({ name, url, activate, width = 800, height = 600, document }: { name: string; url: string; activate: () => void; width?: number | undefined; height?: number | undefined; document?: ArtboardDocumentV1 | undefined }) {
  const comments = useContext(CommentTargets); const frame = useRef<HTMLIFrameElement>(null); const detach = useRef(() => {});
  const attach = () => { detach.current(); if (comments && frame.current && document) detach.current = attachCommentTargets(frame.current, document.id, comments.onAnchor, comments); };
  const host = useRef<HTMLDivElement>(null); const [visible, setVisible] = useState(false);
  useEffect(() => { attach(); return () => detach.current(); }, [comments, document, visible]);
  useEffect(() => {
    if (!host.current || typeof IntersectionObserver === 'undefined') return;
    const observer = new IntersectionObserver(entries => { setVisible(entries.some(entry => entry.isIntersecting)); }, { rootMargin: '300px' });
    observer.observe(host.current); return () => observer.disconnect();
  }, []);
  return <div ref={host} className="virtual-artboard" style={{ width, height }} role="button" tabIndex={0} aria-label={`Edit ${name}`} onClick={event => { event.stopPropagation(); if (!comments) activate(); }} onKeyDown={event => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); event.stopPropagation(); if (!comments) activate(); } }}>
    {visible && <iframe ref={frame} style={{ pointerEvents: comments ? 'auto' : 'none' }} title={`Preview: ${name}`} src={url} sandbox="allow-same-origin" tabIndex={-1} onLoad={event => { if (document) recordProjectionFrame(event.currentTarget, document); attach(); }} />}
  </div>;
}
