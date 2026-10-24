import { useContext, useEffect, useRef } from 'react';
import type { ArtboardDocumentV1 } from '@designcanvas/core';
import { createEditor } from './create-editor.js';
import { attachGestures } from '../canvas/moveable.js';
import type { StudioStore } from '../state/studio-store.js';
import { CommentTargets } from '../comments/CommentMode.js';
import { attachCommentTargets } from '../comments/attach-comment-targets.js';
export function ArtboardEditor({ document, store, selected = [] }: { document: ArtboardDocumentV1; store?: StudioStore; selected?: string[] }) {
  const comments = useContext(CommentTargets);
  const container = useRef<HTMLDivElement>(null);
  const gestures = useRef<ReturnType<typeof attachGestures> | undefined>(undefined);
  useEffect(() => {
    if (!container.current) return;
    const host = container.current.ownerDocument.createElement('div');
    container.current.append(host);
    const active = createEditor(host, document);
    let detach = () => {};
    const attach = () => { detach(); const frame = active.editor.Canvas.getFrameEl(); if (comments && frame) detach = attachCommentTargets(frame, document.id, comments.onAnchor, comments); };
    if (comments) { active.editor.on('canvas:frame:load:body', attach); attach(); }
    else if (store) gestures.current = attachGestures(active.editor, document, store);
    return () => { detach(); active.editor.off('canvas:frame:load:body', attach); gestures.current?.destroy(); gestures.current = undefined; active.destroy(); host.remove(); };
  }, [document, store, comments]);
  useEffect(() => { gestures.current?.select(selected); }, [selected]);
  return <div ref={container} aria-label={`Editor: ${document.name}`} />;
}
