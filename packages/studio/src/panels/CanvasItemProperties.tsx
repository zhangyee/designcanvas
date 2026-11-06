import type { CanvasItemV1 } from '@designcanvas/core';
import type { StudioState, StudioStore } from '../state/studio-store.js';
import { CanvasPropertyField } from './CanvasPropertyField.js';
export function CanvasItemProperties({ item, store, state }: { item: CanvasItemV1; store: StudioStore; state: StudioState }) {
  const props = { item, state, store };
  return <section className="property-groups" aria-label="Canvas item properties"><fieldset disabled={state.pending || (state.textDraftDirty && !state.canvasItemPreview)}>
    <section><h2>{item.type === 'note' ? 'Note' : 'Text'}</h2><small>Canvas object · {item.type === 'note' ? 'User note' : 'Free text'}</small>
      <label>Width<CanvasPropertyField {...props} label="Canvas item width" path={['width']} value={String(item.width)} type="number" /></label>
      <label>Font size<CanvasPropertyField {...props} label="Canvas item font size" path={['style', 'fontSize']} value={String(item.style.fontSize)} type="number" /></label>
      <label>Weight<CanvasPropertyField {...props} label="Canvas item font weight" path={['style', 'fontWeight']} value={item.style.fontWeight} choices={['normal', 'bold']} /></label>
      <label>Color<CanvasPropertyField {...props} label="Canvas item color" path={['style', 'color']} value={item.style.color} swatch /></label>
      {item.type === 'note' && <label>Background<CanvasPropertyField {...props} label="Canvas item background" path={['style', 'backgroundColor']} value={item.style.backgroundColor ?? '#fef4a8'} swatch /></label>}
      <button onClick={() => { void store.execute([{ type: 'canvas.item.delete', itemId: item.id }]); }}>Delete canvas item</button>
    </section>
  </fieldset></section>;
}
