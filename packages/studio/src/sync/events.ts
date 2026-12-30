import type { TaskManifestV1 } from '@designcanvas/core';
import type { StudioStore } from '../state/studio-store.js';
/** EventSource carries Last-Event-ID on reconnect; server returns one manifest on a gap. */
export function subscribeEvents(store: StudioStore): () => void {
  if (typeof EventSource === 'undefined') return () => {};
  const stream = new EventSource(store.client.eventsUrl(store.state.manifest?.taskRevision ?? 0));
  stream.addEventListener('drawing-committed', event => store.committedDrawing(JSON.parse((event as MessageEvent<string>).data)));
  stream.addEventListener('drawing', event => store.draw(JSON.parse((event as MessageEvent<string>).data)));
  stream.addEventListener('revision', event => { store.receive(JSON.parse((event as MessageEvent<string>).data)); });
  stream.addEventListener('manifest', event => {
    const manifest = JSON.parse((event as MessageEvent<string>).data) as TaskManifestV1;
    const old = store.state.manifest?.variants.flatMap(variant => variant.artboards) ?? [];
    const current = manifest.variants.flatMap(variant => variant.artboards);
    const changed = new Set([...current.filter(board => old.find(previous => previous.id === board.id)?.object !== board.object).map(board => board.id), ...old.filter(board => !current.some(next => next.id === board.id)).map(board => board.id)]);
    store.receive({ revision: manifest.taskRevision, changedArtboards: [...changed] });
  });
  stream.onopen = () => store.connection(navigator.onLine ? 'saved' : 'offline'); stream.onerror = () => { store.draw(null); store.connection('offline'); };
  // An established local SSE socket need not error immediately when the browser's
  // networking is disabled. The browser offline event supplies that state promptly.
  const offline = () => store.connection('offline');
  const online = () => { void store.reconnect(); };
  window.addEventListener('offline', offline);
  window.addEventListener('online', online);
  if (!navigator.onLine) offline();
  return () => { window.removeEventListener('offline', offline); window.removeEventListener('online', online); stream.close(); };
}
