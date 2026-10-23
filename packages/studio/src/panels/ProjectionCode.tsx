import { useEffect, useState } from 'react';
import type { StudioStore, StudioState } from '../state/studio-store.js';
export function ProjectionCode({ store, state }: { store: StudioStore; state: StudioState }) {
  const [result, setResult] = useState<{ key: string; text?: string; error?: string }>();
  const id = state.active?.id; const key = `${id}:${state.manifest?.taskRevision}`;
  useEffect(() => {
    let current = true; if (!id) return;
    void store.client.projectionHtml(id).then(text => { if (current) setResult({ key, text }); }, error => { if (current) setResult({ key, error: String(error) }); });
    return () => { current = false; };
  }, [store, key, id]);
  return <section className="projection-code"><h2>Projection HTML</h2><p>Read-only sanitized artboard HTML.</p>{!id ? <p>Select an artboard to view its code.</p> : result?.key !== key ? <p role="status">Loading projection…</p> : result.error ? <p role="alert">{result.error}</p> : <pre aria-label="Projection HTML" tabIndex={0}><code>{result.text}</code></pre>}</section>;
}
