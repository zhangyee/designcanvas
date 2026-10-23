import type { StudioStore, StudioState } from '../state/studio-store.js';
import { record, rootComponent } from '../editor/commands.js';
import { useEffectiveStyle } from './effective-style.js';
import { PropertyField } from './PropertyField.js';
export function ArtboardProperties({ store, state }: { store: StudioStore; state: StudioState }) {
  const active = state.active!;
  const effective = useEffectiveStyle(active);
  const root = rootComponent(active); const style = record(root.style) ? root.style : {};
  const value = (property: string) => String(style[property] ?? effective[property] ?? '');
  const setStyle = async (property: string, nextValue: string) => {
    if (nextValue === value(property) || (nextValue && !CSS.supports(property, nextValue))) return;
    const next = structuredClone(active); const nextStyle = { ...style };
    if (nextValue) nextStyle[property] = nextValue; else delete nextStyle[property];
    rootComponent(next).style = nextStyle;
    await store.execute([{ type: 'artboard.replace', artboard: next }]);
  };
  return <section aria-label="Artboard properties" className="property-groups"><fieldset disabled={state.pending}>
    <section><h2>Artboard</h2><label> Name<PropertyField label="Artboard name" context={active} value={active.name} disabled={state.pending} commit={async draft => { const name = draft.trim(); if (name && name !== active.name) await store.execute([{ type: 'artboard.replace', artboard: { ...active, name } }]); }} /></label>
      {(['width', 'height'] as const).map(dimension => <label key={dimension}>{dimension === 'width' ? 'Width' : 'Height'}<PropertyField label={`Artboard ${dimension}`} context={active} value={String(active[dimension])} type="number" unit="px" disabled={state.pending} commit={async draft => { const next = Number(draft); if (Number.isFinite(next) && next > 0 && next !== active[dimension]) await store.execute([{ type: 'artboard.replace', artboard: { ...active, [dimension]: next } }]); }} /></label>)}
    </section><section><h2>Appearance</h2><label>Background<PropertyField label="Artboard background" context={active} value={value('background-color')} swatch disabled={state.pending} commit={draft => setStyle('background-color', draft)} /></label><label>Radius<PropertyField label="Artboard radius" context={active} value={value('border-radius')} disabled={state.pending} commit={draft => setStyle('border-radius', draft)} /></label></section>
  </fieldset></section>;
}
