import type { ArtboardDocumentV1 } from '@designcanvas/core';
import { useState } from 'react';
import { layers, layerCommand, patchProperties, pasteLayers } from '../editor/commands.js';
import { captureCopyContext } from '../editor/copy-context.js';
import type { LayerClipboard } from '../editor/commands.js';
import { alignLayers } from '../editor/layout.js';
import type { Operation, LayerCommand } from '../editor/commands.js';
import { groupAvailability } from '../canvas/selection.js';
import { measureUngroup, measureAlignment } from '../canvas/geometry.js';
export function LayersPanel({ document, selected, select, execute, fail, disabled, clipboard, setClipboard, actionsOpen, onActionsToggle }: { document: ArtboardDocumentV1; selected: string[]; select: (ids: string[]) => void; execute: (ops: Operation[]) => void; fail: (error: unknown) => void; disabled: boolean; clipboard: LayerClipboard | undefined; setClipboard: (value: LayerClipboard) => void; actionsOpen?: boolean; onActionsToggle?: (open: boolean) => void }) {
  const all = layers(document); const available = groupAvailability(all.filter(layer => selected.includes(layer.id)));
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
  const tree = <div role="tree" aria-label="Layer tree">{all.map(layer => {
    const content = Array.isArray(layer.component.components) ? layer.component.components.find(child => child && typeof child === 'object' && !Array.isArray(child) && child.type === 'textnode') : undefined;
    const label = content && typeof content === 'object' && !Array.isArray(content) && typeof content.content === 'string' ? content.content : document.nodes.find(node => node.id === layer.id)?.semanticRole ?? String(layer.component.tagName ?? 'Container');
    return <button type="button" key={layer.id} data-layer-id={layer.id} style={{ paddingLeft: 8 + layer.depth * 14 }} aria-pressed={selected.includes(layer.id)} onClick={event => select(event.shiftKey ? selected.includes(layer.id) ? selected.filter(id => id !== layer.id) : [...selected, layer.id] : [layer.id])}><span aria-hidden="true">◇ </span>{label}</button>;
  })}</div>;
  return <section aria-label="Layers"><h2>Layers</h2><fieldset disabled={disabled}>{tree}<details className="layer-actions" open={actionsOpen} onToggle={event => onActionsToggle?.(event.currentTarget.open)}><summary>Layer actions</summary>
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
