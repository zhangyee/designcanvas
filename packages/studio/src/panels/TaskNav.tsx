import { useEffect, useState, type ReactNode } from 'react';
import { useHierarchyTree } from './useHierarchyTree.js';
import { Icon } from '../canvas/Icons.js';
import type { ArtboardDocumentV1 } from '@designcanvas/core';
import type { StudioStore, StudioState } from '../state/studio-store.js';
import { layerCommand, duplicateArtboard, layers } from '../editor/commands.js';
export function TaskNav({ store, state, children }: { store: StudioStore; state: StudioState; children?: ReactNode }) {
  const active = state.active;
  const all = active ? layers(active) : [];
  const selectionPaths = state.selected.map(id => {
    const path = [id]; let layer = all.find(item => item.id === id);
    while (layer?.parentId) { path.push(layer.parentId); layer = all.find(item => item.id === layer!.parentId); }
    return path;
  });
  const selectionKey = JSON.stringify([active?.id, selectionPaths]);
  const tree = useHierarchyTree(selectionKey, selectionPaths);
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());
  useEffect(() => { if (active) setCollapsed(previous => { const next = new Set(previous); next.delete(active.id); return next; }); }, [active?.id, selectionKey]);
  const variant = state.manifest?.variants.find(item => item.id === state.activeVariantId) ?? state.manifest?.variants.find(item => item.artboards.some(board => board.id === active?.id)) ?? state.manifest?.variants[0];
  const count = state.manifest?.variants.reduce((total, item) => total + item.artboards.length, 0) ?? 0;
  const duplicate = () => { if (!active || !variant) return; void store.execute([{ type: 'artboard.create', variantId: variant.id, artboard: duplicateArtboard(active) }]); };
  const create = () => { if (!variant) return; const copy: ArtboardDocumentV1 = { schemaVersion: 1, id: crypto.randomUUID(), taskRevision: state.manifest?.taskRevision ?? 0, artboardRevision: 0, name: 'Untitled artboard', semanticSlot: active?.semanticSlot ?? 'page', width: active?.width ?? 800, height: active?.height ?? 600, nodes: [], interactions: [], projectData: { pages: [{ component: { type: 'wrapper', components: [] } }] } }; void store.execute([{ type: 'artboard.create', variantId: variant.id, artboard: layerCommand(copy, { type: 'create', kind: 'container' }) }]); };
  return <section aria-label="Artboard navigation" className="artboard-hierarchy"><div ref={tree} role="tree" aria-label="Artboards and layers" aria-multiselectable="true" aria-describedby="hierarchy-keyboard-help">{state.manifest?.variants.map(item => <div key={item.id} role="group" aria-label={item.name}>{state.manifest!.variants.length > 1 && <h3>{item.name}</h3>}{item.artboards.map(board => {
    const expanded = active?.id === board.id && !collapsed.has(board.id); const selected = active?.id === board.id && !state.selected.length && !state.selectedCanvasItemIds.length;
    return <div key={board.id} role="treeitem" aria-label={board.name} aria-selected={selected} aria-expanded={expanded}>
      <div className="hierarchy-row" data-selected={selected}>
        <button className="hierarchy-disclosure" disabled={state.pending} aria-label={`${expanded ? 'Collapse' : 'Expand'} ${board.name}`} onClick={() => { if (active?.id !== board.id) { void store.activate(board.id); return; } setCollapsed(previous => { const next = new Set(previous); if (expanded) next.add(board.id); else next.delete(board.id); return next; }); }}><Icon name="down" /></button>
        <button className="hierarchy-label" type="button" aria-pressed={selected} disabled={state.pending} onClick={() => { if (board.id === active?.id) store.select([]); else void store.activate(board.id); }}><Icon name="artboard" /><span>{board.name}</span><small> #{state.manifest?.artboardNumbers?.[board.id] ?? (state.manifest?.variants.flatMap(variant => variant.artboards).findIndex(candidate => candidate.id === board.id) ?? 0) + 1}</small></button>
      </div>{expanded && children}
    </div>;
  })}</div>)}</div>
    <p id="hierarchy-keyboard-help" className="visually-hidden">Arrow keys navigate and expand. Enter or Space selects. Shift extends selection. F2 accesses layer visibility and lock; Escape returns to the row.</p>
    {!state.briefConfirmed && <p>Confirm the design brief before creating artboards.</p>}
    <details className="artboard-actions"><summary>Artboard actions</summary><fieldset disabled={state.pending}><div className="toolbar"><button disabled={!variant || count >= 30 || !state.briefConfirmed} title={count >= 30 ? '30 artboards maximum. Split this task.' : undefined} onClick={create}>New artboard</button>{active && <><button disabled={count >= 30 || !state.briefConfirmed} onClick={duplicate}>Duplicate artboard</button><button onClick={() => { void store.execute([{ type: 'artboard.delete', artboardId: active.id }]); }}>Delete artboard</button><button disabled={!variant || variant.artboards[0]?.id === active.id} onClick={() => { if (!variant) return; const ids = variant.artboards.map(board => board.id); const from = ids.indexOf(active.id); [ids[from - 1], ids[from]] = [ids[from]!, ids[from - 1]!]; void store.execute([{ type: 'artboard.reorder', variantId: variant.id, artboardIds: ids }]); }}>Move artboard earlier</button></>}</div></fieldset></details>
  </section>;
}
