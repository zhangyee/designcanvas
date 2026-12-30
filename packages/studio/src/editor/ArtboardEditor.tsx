import { useContext, useEffect, useRef } from 'react';
import type { ArtboardDocumentV1 } from '@designcanvas/core';
import { createEditor } from './create-editor.js';
import { attachFrameHover } from '../annotations/frame-hover.js';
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
    const attach = () => {
      detach();
      const { editor } = active;
      const frame = editor.Canvas.getFrameEl();
      const body = editor.Canvas.getBody();
      if (!frame || !body) return;
      editor.getWrapper()?.onAll(component => component.set({ draggable: false, droppable: false, selectable: false, hoverable: false, editable: false, resizable: false }));
      for (const node of document.nodes) {
        const element = body.querySelector<HTMLElement>(`[data-dc-id="${node.id}"]`);
        if (element && node.hidden) element.style.display = 'none';
      }
      detach = comments
        ? attachCommentTargets(frame, document.id, comments.onAnchor, comments)
        : attachFrameHover(frame, 'select', () => store?.state.textDraftDirty ? undefined : { board: document });
    };
    active.editor.on('load', attach);
    active.editor.on('canvas:frame:load:body', attach);
    attach();
    if (!comments && store) gestures.current = attachGestures(active.editor, document, store);
    return () => { detach(); active.editor.off('load', attach); active.editor.off('canvas:frame:load:body', attach); gestures.current?.destroy(); gestures.current = undefined; active.destroy(); host.remove(); };
  }, [document, store, comments]);
  useEffect(() => { gestures.current?.select(selected); }, [selected]);
  return <div ref={container} aria-label={`Editor: ${document.name}`} />;
}
