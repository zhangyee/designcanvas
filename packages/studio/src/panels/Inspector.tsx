import type { ArtboardDocumentV1 } from '@designcanvas/core';
import { layers, patchProperties, record, replaceText, replaceImage } from '../editor/commands.js';
import type { Operation } from '../editor/commands.js';
import { setLayout, layoutMode } from '../editor/layout.js';
import type { LayoutMode } from '../editor/layout.js';
const fields = [ ['Font', 'font-family'], ['Font size', 'font-size'], ['Font weight', 'font-weight'], ['Line height', 'line-height'], ['Text align', 'text-align'], ['Text color', 'color'], ['Fill', 'fill'], ['Background', 'background-color'], ['Width', 'width'], ['Height', 'height'], ['Min width', 'min-width'], ['Max width', 'max-width'], ['Min height', 'min-height'], ['Max height', 'max-height'], ['Padding', 'padding'], ['Margin', 'margin'], ['Gap', 'gap'], ['Grid columns', 'grid-template-columns'], ['Grid rows', 'grid-template-rows'], ['Align items', 'align-items'], ['Distribute', 'justify-content'], ['Border', 'border'], ['Radius', 'border-radius'], ['Shadow', 'box-shadow'], ['Opacity', 'opacity'] ] as const;
export function Inspector({ document, selected, execute, fail, disabled }: { document: ArtboardDocumentV1; selected: string[]; execute: (ops: Operation[]) => void; fail: (error: unknown) => void; disabled: boolean }) {
  const layer = layers(document).find(item => item.id === selected[0]);
  if (!layer) return <aside aria-label="Inspector"><h2>Inspector</h2><p>Select layers to edit.</p></aside>;
  const style = record(layer.component.style) ? layer.component.style : {};
  const perform = (action: () => Operation[]) => { try { execute(action()); } catch (error) { fail(error); } };
  const text = Array.isArray(layer.component.components) ? layer.component.components.filter(record).filter(child => child.type === 'textnode').map(child => child.content).join('') : String(layer.component.content ?? '');
  return <aside aria-label="Inspector"><h2>Inspector</h2><fieldset disabled={disabled}>
    <label>Text content<textarea aria-label="Text content" key={`${layer.id}:${text}`} defaultValue={text} onBlur={event => {
      if (event.target.value === text) return;
      // Text replacement is structural when Grapes stores text children; never leave two content sources.
      perform(() => [{ type: 'artboard.replace', artboard: replaceText(document, selected, event.target.value) }]);
    }} /></label>
    <label>Image asset URL<input key={`${layer.id}:image`} placeholder="/assets/… or local data URL" defaultValue={String(layer.component.src ?? (record(layer.component.attributes) ? layer.component.attributes.src ?? '' : ''))} onBlur={event => { const value = event.target.value; if (!value) return; perform(() => [{ type: 'artboard.replace', artboard: replaceImage(document, selected, value) }]); }} /></label>
    <label>Layout<select value={layoutMode(layer.component)} onChange={event => perform(() => [{ type: 'artboard.replace', artboard: setLayout(document, layer.id, event.target.value as LayoutMode) }])}>{['Free', 'Row', 'Column', 'Grid'].map(mode => <option key={mode}>{mode}</option>)}</select></label>
    {fields.map(([label, property]) => <label key={property}>{label}<input key={`${layer.id}:${String(style[property] ?? '')}`} defaultValue={String(style[property] ?? '')} onBlur={event => { if (event.target.value !== String(style[property] ?? '')) perform(() => patchProperties(document, selected, ['style', property], event.target.value)); }} /></label>)}
    <div className="toolbar">{(['X', 'Y'] as const).map(axis => <button key={axis} onClick={() => perform(() => selected.flatMap(id => { const target = layers(document).find(item => item.id === id)!; const transform = record(target.component.style) ? String(target.component.style.transform ?? '') : ''; const flip = `scale${axis}(-1)`; return patchProperties(document, [id], ['style', 'transform'], transform.includes(flip) ? transform.replace(flip, '').trim() : `${transform} ${flip}`.trim()); }))}>Flip {axis}</button>)}</div>
  </fieldset></aside>;
}
