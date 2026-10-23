import type { ArtboardDocumentV1 } from '@designcanvas/core';
import { layers, patchProperties, record, replaceText, replaceImage } from '../editor/commands.js';
import type { Operation } from '../editor/commands.js';
import { setLayout, layoutMode } from '../editor/layout.js';
import type { LayoutMode } from '../editor/layout.js';
const typography = [['Font', 'font-family'], ['Font size', 'font-size'], ['Font weight', 'font-weight'], ['Line height', 'line-height'], ['Text align', 'text-align'], ['Text color', 'color']] as const;
const layout = [['Width', 'width'], ['Height', 'height'], ['Padding', 'padding'], ['Margin', 'margin'], ['Gap', 'gap']] as const;
const appearance = [['Fill', 'fill'], ['Background', 'background-color'], ['Radius', 'border-radius'], ['Opacity', 'opacity']] as const;
const advanced = [['Min width', 'min-width'], ['Max width', 'max-width'], ['Min height', 'min-height'], ['Max height', 'max-height'], ['Grid columns', 'grid-template-columns'], ['Grid rows', 'grid-template-rows'], ['Align items', 'align-items'], ['Distribute', 'justify-content'], ['Border', 'border'], ['Shadow', 'box-shadow']] as const;
export function Inspector({ document, selected, execute, fail, disabled, mode = 'properties' }: { document: ArtboardDocumentV1; selected: string[]; execute: (ops: Operation[]) => void; fail: (error: unknown) => void; disabled: boolean; mode?: 'properties' | 'tweaks' }) {
  const layer = layers(document).find(item => item.id === selected[0]);
  if (!layer) return <section aria-label="Inspector"><p>Select layers to edit.</p></section>;
  const style = record(layer.component.style) ? layer.component.style : {};
  const perform = (action: () => Operation[]) => { try { execute(action()); } catch (error) { fail(error); } };
  const text = Array.isArray(layer.component.components) ? layer.component.components.filter(record).filter(child => child.type === 'textnode').map(child => child.content).join('') : String(layer.component.content ?? '');
  const fields = (items: readonly (readonly [string, string])[]) => <div className="property-fields">{items.map(([label, property]) => <label key={property}>{label}<input key={`${layer.id}:${String(style[property] ?? '')}`} defaultValue={String(style[property] ?? '')} onBlur={event => { if (event.target.value !== String(style[property] ?? '')) perform(() => patchProperties(document, selected, ['style', property], event.target.value)); }} /></label>)}</div>;
  const image = layer.component.tagName === 'img' || layer.component.type === 'image';
  return <section aria-label="Inspector" className="property-groups"><fieldset disabled={disabled}>
    {mode === 'properties' ? <>
      {!image && <section><h2>Typography</h2><label>Text content<textarea aria-label="Text content" key={`${layer.id}:${text}`} defaultValue={text} onBlur={event => { if (event.target.value !== text) perform(() => [{ type: 'artboard.replace', artboard: replaceText(document, selected, event.target.value) }]); }} /></label>{fields(typography)}</section>}
      {image && <section><h2>Image</h2><label>Image asset URL<input key={`${layer.id}:image`} placeholder="Choose a local asset" defaultValue={String(layer.component.src ?? (record(layer.component.attributes) ? layer.component.attributes.src ?? '' : ''))} onBlur={event => { const value = event.target.value; if (value) perform(() => [{ type: 'artboard.replace', artboard: replaceImage(document, selected, value) }]); }} /></label></section>}
      <section><h2>Layout</h2><label>Layout<select value={layoutMode(layer.component)} onChange={event => perform(() => [{ type: 'artboard.replace', artboard: setLayout(document, layer.id, event.target.value as LayoutMode) }])}>{['Free', 'Row', 'Column', 'Grid'].map(value => <option key={value}>{value}</option>)}</select></label>{fields(layout)}</section>
      <section><h2>Appearance</h2>{fields(appearance)}</section>
    </> : <><section><h2>Advanced layout & appearance</h2>{fields(advanced)}</section><section><h2>Transform</h2><div className="toolbar">{(['X', 'Y'] as const).map(axis => <button key={axis} onClick={() => perform(() => selected.flatMap(id => { const target = layers(document).find(item => item.id === id)!; const transform = record(target.component.style) ? String(target.component.style.transform ?? '') : ''; const flip = `scale${axis}(-1)`; return patchProperties(document, [id], ['style', 'transform'], transform.includes(flip) ? transform.replace(flip, '').trim() : `${transform} ${flip}`.trim()); }))}>Flip {axis}</button>)}</div></section></>}
  </fieldset></section>;
}
