import { useEffect, useState } from 'react';
import type { ArtboardDocumentV1 } from '@designcanvas/core';
import { renderedFrame } from '../annotations/rendered-frame.js';
/** Display-only styles from the active editor's proven current body. Never retain DOM nodes. */
export function useEffectiveStyle(document: ArtboardDocumentV1, nodeId?: string) {
  const [result, setResult] = useState<{ document: ArtboardDocumentV1; nodeId?: string | undefined; values: Record<string, string> }>();
  useEffect(() => {
    let timer = 0; let cancelled = false;
    const read = () => {
      if (cancelled) return;
      const frame = globalThis.document.querySelector<HTMLIFrameElement>('.gjs-frame');
      try {
        if (frame?.isConnected && renderedFrame(frame, document)) {
          const dom = frame.contentDocument; const element = nodeId ? dom?.querySelector(`[data-dc-id="${CSS.escape(nodeId)}"]`) : dom?.body;
          if (element && dom?.defaultView) {
            const style = dom.defaultView.getComputedStyle(element); const values: Record<string, string> = {};
            for (const property of [...style, 'border-radius', 'padding', 'margin', 'gap', 'border']) values[property] = style.getPropertyValue(property);
            setResult({ document, nodeId, values }); return;
          }
        }
      } catch { /* A detached or inaccessible frame is never an effective-value source. */ }
      timer = requestAnimationFrame(read);
    };
    read(); return () => { cancelled = true; cancelAnimationFrame(timer); };
  }, [document, nodeId]);
  return result?.document === document && result.nodeId === nodeId ? result.values : {};
}
