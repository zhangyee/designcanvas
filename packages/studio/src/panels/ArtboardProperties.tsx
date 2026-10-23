import type { StudioStore, StudioState } from '../state/studio-store.js';
import { record, rootComponent } from '../editor/commands.js';
export function ArtboardProperties({ store, state }: { store: StudioStore; state: StudioState }) {
  const active = state.active; if (!active) return null;
  const root = rootComponent(active); const style = record(root.style) ? root.style : {};
  const setStyle = (property: string, value: string) => {
    if (value === String(style[property] ?? '')) return;
    const next = structuredClone(active); rootComponent(next).style = { ...style, [property]: value };
    void store.execute([{ type: 'artboard.replace', artboard: next }]);
  };
  return <section aria-label="Artboard properties" className="property-groups"><fieldset disabled={state.pending}>
    <section><h2>Artboard</h2><label>Artboard name<input key={`${active.id}:${active.name}`} defaultValue={active.name} onBlur={event => { const name = event.target.value.trim(); if (name && name !== active.name) void store.execute([{ type: 'artboard.replace', artboard: { ...active, name } }]); }} /></label>
      <div className="property-pair">{(['width', 'height'] as const).map(dimension => <label key={dimension}>{dimension === 'width' ? 'Width' : 'Height'}<input aria-label={`Artboard ${dimension}`} type="number" min="1" key={`${active.id}:${active[dimension]}`} defaultValue={active[dimension]} onBlur={event => { const value = Number(event.target.value); if (value > 0 && value !== active[dimension]) void store.execute([{ type: 'artboard.replace', artboard: { ...active, [dimension]: value } }]); }} /></label>)}</div>
    </section><section><h2>Appearance</h2><label>Background<input aria-label="Artboard background" key={`${active.id}:background:${String(style['background-color'] ?? '')}`} defaultValue={String(style['background-color'] ?? '')} placeholder="#ffffff" onBlur={event => setStyle('background-color', event.target.value)} /></label><label>Radius<input aria-label="Artboard radius" key={`${active.id}:radius:${String(style['border-radius'] ?? '')}`} defaultValue={String(style['border-radius'] ?? '')} placeholder="0px" onBlur={event => setStyle('border-radius', event.target.value)} /></label></section>
  </fieldset></section>;
}
