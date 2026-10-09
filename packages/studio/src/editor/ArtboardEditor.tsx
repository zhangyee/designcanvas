import { useEffect, useRef } from 'react';
import type { ArtboardDocumentV1 } from '@designcanvas/core';
import { createEditor } from './create-editor.js';
export function ArtboardEditor({ document }: { document: ArtboardDocumentV1 }) {
  const container = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!container.current) return;
    const host = container.current.ownerDocument.createElement('div');
    container.current.append(host);
    const active = createEditor(host, document);
    return () => { active.destroy(); host.remove(); };
  }, [document]);
  return <div ref={container} aria-label={`Editor: ${document.name}`} />;
}
