import { useEffect, useRef } from 'react';
import type { ArtboardDocumentV1 } from '@designcanvas/core';
import { createEditor } from './create-editor.js';
import { attachGestures } from '../canvas/moveable.js';
import type { StudioStore } from '../state/studio-store.js';
export function ArtboardEditor({ document, store, selected = [] }: { document: ArtboardDocumentV1; store?: StudioStore; selected?: string[] }) {
  const container = useRef<HTMLDivElement>(null);
  const gestures = useRef<ReturnType<typeof attachGestures> | undefined>(undefined);
  useEffect(() => {
    if (!container.current) return;
    const host = container.current.ownerDocument.createElement('div');
    container.current.append(host);
    const active = createEditor(host, document);
    if (store) gestures.current = attachGestures(active.editor, document, store);
    return () => { gestures.current?.destroy(); gestures.current = undefined; active.destroy(); host.remove(); };
  }, [document, store]);
  useEffect(() => { gestures.current?.select(selected); }, [selected]);
  return <div ref={container} aria-label={`Editor: ${document.name}`} />;
}
