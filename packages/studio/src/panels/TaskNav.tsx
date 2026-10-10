import { useState } from 'react';
import type { ArtboardDocumentV1 } from '@designcanvas/core';
import type { StudioStore, StudioState } from '../state/studio-store.js';
import { layerCommand, duplicateArtboard } from '../editor/commands.js';
export function TaskNav({ store, state }: { store: StudioStore; state: StudioState }) {
  const [name, setName] = useState(''); const active = state.active;
  const variant = state.manifest?.variants.find(item => item.id === state.activeVariantId) ?? state.manifest?.variants.find(item => item.artboards.some(board => board.id === active?.id)) ?? state.manifest?.variants[0];
  const count = state.manifest?.variants.reduce((total, item) => total + item.artboards.length, 0) ?? 0;
  const duplicate = () => { if (!active || !variant) return; void store.execute([{ type: 'artboard.create', variantId: variant.id, artboard: duplicateArtboard(active) }]); };
  const create = () => { if (!variant) return; const copy: ArtboardDocumentV1 = { schemaVersion: 1, id: crypto.randomUUID(), taskRevision: state.manifest?.taskRevision ?? 0, artboardRevision: 0, name: 'Untitled artboard', semanticSlot: active?.semanticSlot ?? 'page', width: active?.width ?? 800, height: active?.height ?? 600, nodes: [], interactions: [], projectData: { pages: [{ component: { type: 'wrapper', components: [] } }] } }; void store.execute([{ type: 'artboard.create', variantId: variant.id, artboard: layerCommand(copy, { type: 'create', kind: 'container' }) }]); };
  return <section aria-label="Artboard navigation"><h2>{state.manifest?.name}</h2>{state.manifest?.variants.map(item => <section key={item.id}><h3>{item.name}</h3>{item.artboards.map(board => <button type="button" key={board.id} aria-pressed={active?.id === board.id} disabled={state.pending} onClick={() => { setName(''); void store.activate(board.id); }}>{board.name}<small> #{state.manifest?.artboardNumbers?.[board.id] ?? (state.manifest?.variants.flatMap(variant => variant.artboards).findIndex(candidate => candidate.id === board.id) ?? 0) + 1}</small></button>)}</section>)}
    {!state.briefConfirmed && <p>Confirm the design brief before creating artboards.</p>}
    {!active && <button disabled={state.pending || !variant || count >= 30 || !state.briefConfirmed} onClick={create}>New artboard</button>}
    {active && <fieldset disabled={state.pending}><div className="toolbar"><button disabled={count >= 30 || !state.briefConfirmed} title={count >= 30 ? '30 artboards maximum. Split this task.' : undefined} onClick={create}>New artboard</button><button disabled={count >= 30 || !state.briefConfirmed} onClick={duplicate}>Duplicate artboard</button><button onClick={() => { void store.execute([{ type: 'artboard.delete', artboardId: active.id }]); }}>Delete artboard</button></div>
      <label>Artboard name<input key={active.id + active.name} defaultValue={active.name} onChange={event => setName(event.target.value)} onBlur={() => { if (name.trim() && name !== active.name) void store.execute([{ type: 'artboard.replace', artboard: { ...active, name: name.trim() } }]); }} /></label>
      {(['width', 'height'] as const).map(dimension => <label key={dimension}>Artboard {dimension}<input type="number" min="1" key={`${active.id}:${active[dimension]}`} defaultValue={active[dimension]} onBlur={event => { const value = Number(event.target.value); if (value > 0 && value !== active[dimension]) void store.execute([{ type: 'artboard.replace', artboard: { ...active, [dimension]: value } }]); }} /></label>)}
      <button disabled={!variant || variant.artboards[0]?.id === active.id} onClick={() => { if (!variant) return; const ids = variant.artboards.map(board => board.id); const from = ids.indexOf(active.id); [ids[from - 1], ids[from]] = [ids[from]!, ids[from - 1]!]; void store.execute([{ type: 'artboard.reorder', variantId: variant.id, artboardIds: ids }]); }}>Move artboard earlier</button>
    </fieldset>}
  </section>;
}
