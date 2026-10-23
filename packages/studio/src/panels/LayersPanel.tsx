import type { ArtboardDocumentV1 } from '@designcanvas/core';
import { useEffect, useState, type ReactNode } from 'react';
import { layers, layerCommand, patchProperties, pasteLayers } from '../editor/commands.js';
import { Icon } from '../canvas/Icons.js';
import { captureCopyContext } from '../editor/copy-context.js';
import type { LayerClipboard } from '../editor/commands.js';
import { alignLayers } from '../editor/layout.js';
import type { Operation, LayerCommand } from '../editor/commands.js';
import { groupAvailability } from '../canvas/selection.js';
import { measureUngroup, measureAlignment } from '../canvas/geometry.js';
export function LayersPanel({ document, selected, select, execute, fail, disabled, clipboard, setClipboard, actionsOpen, onActionsToggle }: { document: ArtboardDocumentV1; selected: string[]; select: (ids: string[]) => void; execute: (ops: Operation[]) => void; fail: (error: unknown) => void; disabled: boolean; clipboard: LayerClipboard | undefined; setClipboard: (value: LayerClipboard) => void; actionsOpen?: boolean; onActionsToggle?: (open: boolean) => void }) {
  const all = layers(document); const available = groupAvailability(all.filter(layer => selected.includes(layer.id)));
  const [collapsed, setCollapsed] = useState<Set<string>>(() => new Set(all.filter(layer => all.some(child => child.parentId === layer.id)).map(layer => layer.id)));
  const selectionKey = JSON.stringify(selected);
  const ancestry = selected.map(id => {
    const parents: string[] = []; let layer = all.find(item => item.id === id);
    while (layer?.parentId) { parents.push(layer.parentId); layer = all.find(item => item.id === layer!.parentId); }
    return parents;
  });
  // Canonical reparenting can retain selection. Only changed ancestry or
  // selection reveals it again; style refreshes preserve manual disclosure.
  const ancestryKey = JSON.stringify(ancestry);
  useEffect(() => {
    setCollapsed(previous => { const next = new Set(previous); for (const parents of ancestry) for (const id of parents) next.delete(id); return next; });
  }, [selectionKey, ancestryKey, document.id]);
  const [entered, setEntered] = useState<string>();
  const parentId = all.some(layer => layer.id === entered) ? entered : undefined;
  const selectedLayer = all.find(layer => layer.id === selected[0]);
  const canEnter = selected.length === 1 && selectedLayer && !['img', 'input', 'br', 'hr', 'wbr', 'col'].includes(String(selectedLayer.component.tagName));
  const copy = (boundary: 'detached' | 'same-parent' = 'detached') => { const dom = globalThis.document.querySelector<HTMLIFrameElement>('.gjs-frame')?.contentDocument; if (!dom) throw new Error('COPY_CONTEXT_UNAVAILABLE'); return captureCopyContext(document, selected, dom, boundary); };
  const command = (input: LayerCommand) => { try {
    if (input.type === 'ungroup') { const frame = globalThis.document.querySelector<HTMLIFrameElement>('.gjs-frame'); if (!frame?.contentDocument) throw new Error('UNGROUP_GEOMETRY_UNAVAILABLE'); input = { ...input, geometry: measureUngroup(frame.contentDocument, input.ids) }; }
    execute([{ type: 'artboard.replace', artboard: layerCommand(document, input, input.type === 'duplicate' ? copy('same-parent') : undefined) }]);
  } catch (error) { fail(error); } };
  const flag = (field: 'locked' | 'hidden') => { try { execute(selected.flatMap(id => patchProperties(document, [id], [field], !document.nodes.find(node => node.id === id)?.[field]))); } catch (error) { fail(error); } };
  const rowFlag = (id: string, field: 'locked' | 'hidden') => { try { execute(patchProperties(document, [id], [field], !document.nodes.find(node => node.id === id)?.[field])); } catch (error) { fail(error); } };
  const branch = (parentId?: string): ReactNode => all.filter(layer => layer.parentId === parentId).map(layer => {
    const content = Array.isArray(layer.component.components) ? layer.component.components.find(child => child && typeof child === 'object' && !Array.isArray(child) && child.type === 'textnode') : undefined;
    const label = content && typeof content === 'object' && !Array.isArray(content) && typeof content.content === 'string' ? content.content : document.nodes.find(node => node.id === layer.id)?.semanticRole ?? String(layer.component.tagName ?? 'Container');
    const node = document.nodes.find(node => node.id === layer.id); const hasChildren = all.some(child => child.parentId === layer.id); const expanded = !collapsed.has(layer.id);
    return <div key={layer.id} role="treeitem" aria-label={label} aria-selected={selected.includes(layer.id)} aria-expanded={hasChildren ? expanded : undefined}>
      <div className="hierarchy-row" data-layer-row={layer.id} data-selected={selected.includes(layer.id)} data-hidden={node?.hidden} style={{ paddingLeft: 18 + layer.depth * 14 }}>
        {hasChildren ? <button className="hierarchy-disclosure" aria-label={`${expanded ? 'Collapse' : 'Expand'} ${label}`} onClick={() => setCollapsed(previous => { const next = new Set(previous); if (expanded) next.add(layer.id); else next.delete(layer.id); return next; })}><Icon name="down" /></button> : <span className="hierarchy-spacer" />}
        <button className="hierarchy-label" type="button" data-layer-id={layer.id} aria-pressed={selected.includes(layer.id)} onClick={event => select(event.shiftKey ? selected.includes(layer.id) ? selected.filter(id => id !== layer.id) : [...selected, layer.id] : [layer.id])}><Icon name={hasChildren ? 'group' : 'layer'} /><span>{label}</span></button>
        <button className="hierarchy-flag" aria-label={`${node?.hidden ? 'Show' : 'Hide'} ${label}`} aria-pressed={!!node?.hidden} onClick={() => rowFlag(layer.id, 'hidden')}><Icon name={node?.hidden ? 'hidden' : 'visible'} /></button>
        <button className="hierarchy-flag" aria-label={`${node?.locked ? 'Unlock' : 'Lock'} ${label}`} aria-pressed={!!node?.locked} onClick={() => rowFlag(layer.id, 'locked')}><Icon name={node?.locked ? 'locked' : 'unlocked'} /></button>
      </div>
      {hasChildren && expanded && <div role="group">{branch(layer.id)}</div>}
    </div>;
  });
  return <section aria-label="Layers" className="layer-hierarchy"><fieldset disabled={disabled}><div role="group" aria-label="Layer tree">{branch()}</div><details className="layer-actions" open={actionsOpen} onToggle={event => onActionsToggle?.(event.currentTarget.open)}><summary>Layer actions</summary>
    <div className="toolbar"><button disabled={!canEnter} onClick={() => setEntered(selected[0])}>Enter container</button><button disabled={!parentId} onClick={() => setEntered(undefined)}>Exit container</button></div>
    {parentId && <small>Creating inside selected container</small>}
    <div className="toolbar">{(['text', 'shape', 'container', 'image'] as const).map(kind => <button key={kind} disabled={document.nodes.length >= 3000} onClick={() => command({ type: 'create', kind, ...(parentId ? { parentId } : {}) })}>Add {kind}</button>)}</div>
    <div className="toolbar"><button disabled={!available.enabled} title={available.reason} onClick={() => command({ type: 'group', ids: selected })}>Group</button><button disabled={!selected.length} onClick={() => command({ type: 'ungroup', ids: selected })}>Ungroup</button></div>
    {!available.enabled && selected.length > 1 && <small>{available.reason}</small>}
    <div className="toolbar">{(['duplicate', 'delete'] as const).map(type => <button key={type} disabled={!selected.length} onClick={() => command({ type, ids: selected })}>{type === 'duplicate' ? 'Duplicate' : 'Delete'}</button>)}<button disabled={!selected.length} onClick={() => flag('hidden')}>Show / hide</button><button disabled={!selected.length} onClick={() => flag('locked')}>Lock / unlock</button></div>
    <div className="toolbar"><button disabled={!selected.length} onClick={() => { try { setClipboard(copy()); } catch (error) { fail(error); } }}>Copy</button><button disabled={!clipboard || document.nodes.length >= 3000} onClick={() => { try { if (clipboard) execute([{ type: 'artboard.replace', artboard: pasteLayers(document, clipboard, parentId) }]); } catch (error) { fail(error); } }}>Paste</button></div>
    <label>Align / distribute<select value="" disabled={selected.length < 2} onChange={event => { try { const dom = globalThis.document.querySelector<HTMLIFrameElement>('.gjs-frame')?.contentDocument; if (!dom) throw new Error('ALIGN_GEOMETRY_UNAVAILABLE'); execute(alignLayers(document, selected, event.target.value as Parameters<typeof alignLayers>[2], measureAlignment(dom, selected))); } catch (error) { fail(error); } }}><option value="">Choose alignment</option>{['left', 'right', 'top', 'bottom', 'center', 'distribute'].map(value => <option key={value}>{value}</option>)}</select></label>
  </details></fieldset></section>;
}
