import { useEffect, useState } from 'react';
import type { ArtboardDocumentV1, TaskManifestV1 } from '@designcanvas/core';
import { createStudioClient } from './api/client.js';
import type { StudioClient } from './api/client.js';
import { ArtboardEditor } from './editor/ArtboardEditor.js';
const defaultClient = createStudioClient();
export function App({ client = defaultClient }: { client?: StudioClient }) {
  const [manifest, setManifest] = useState<TaskManifestV1>();
  const [selected, setSelected] = useState<string>();
  const [active, setActive] = useState<ArtboardDocumentV1>();
  const [error, setError] = useState<string>();
  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        await client.bootstrap(); const task = await client.manifest();
        if (!cancelled) { setManifest(task); setSelected(task.variants[0]?.artboards[0]?.id); }
      } catch (failure) { if (!cancelled) setError(failure instanceof Error ? failure.message : 'Studio unavailable'); }
    })();
    return () => { cancelled = true; };
  }, [client]);
  useEffect(() => {
    if (!selected) return;
    let cancelled = false;
    void client.artboard(selected).then(document => { if (!cancelled) { setActive(document); setError(undefined); } }, failure => {
      if (!cancelled) setError(failure instanceof Error ? failure.message : 'Artboard unavailable');
    });
    return () => { cancelled = true; };
  }, [client, selected]);
  return <main className="studio-shell">
    <header><strong>DesignCanvas</strong><span>{manifest?.name ?? 'Loading session…'}</span></header>
    <aside aria-label="Artboard navigation">{manifest?.variants.map(variant => <section key={variant.id}>
      <h2>{variant.name}</h2>{variant.artboards.map(board => <button type="button" key={board.id} aria-pressed={selected === board.id} onClick={() => setSelected(board.id)}>{board.name}</button>)}
    </section>)}</aside>
    <section className="studio-canvas" aria-label="Design canvas">
      {error && <p role="alert">{error}</p>}
      {active && <ArtboardEditor document={active} />}
      {manifest && !manifest.variants.some(variant => variant.artboards.length) && <p>No artboards yet. Confirm the design brief before generating artboards.</p>}
    </section>
  </main>;
}
