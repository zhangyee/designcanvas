import type { StudioState, StudioStore } from '../state/studio-store.js';
export function VariantsPanel({ store, state }: { store: StudioStore; state: StudioState }) {
  return <section aria-label="Variants"><h2>Variants</h2><button disabled={state.pending || !state.manifest || !!state.manifest.readOnly} onClick={() => { void store.execute([{ type: 'variant.create', variantId: crypto.randomUUID(), artboards: [] }], false); }}>New variant</button>
    {state.manifest?.variants.map(variant => <div key={variant.id}><span>{variant.name} · Variant #{variant.number}</span><button disabled={state.pending || !!state.manifest?.readOnly} aria-pressed={state.activeVariantId === variant.id} onClick={() => { void store.activateVariant(variant.id); }}>Use Variant #{variant.number}</button><button disabled={state.pending || !!state.manifest?.readOnly} onClick={() => { void store.execute([{ type: 'variant.delete', variantId: variant.id }], false); }}>Delete Variant #{variant.number}</button></div>)}
  </section>;
}
