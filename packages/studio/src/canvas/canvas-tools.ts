import type { ArtboardDocumentV1, CanvasItemV1 } from '@designcanvas/core';
import type { StudioState } from '../state/studio-store.js';
export type CanvasTool = 'select' | 'hand' | 'text' | 'artboard' | 'note';
export const toolKeys = { select: 'V', hand: 'H', text: 'T', artboard: 'A', note: 'N', comment: 'C' } as const;
export const shortcutTools = new Map(Object.entries(toolKeys).map(([tool, key]) => [key.toLowerCase(), tool as keyof typeof toolKeys]));
export function inputOwnsKey(event: KeyboardEvent) {
  const target = event.target instanceof HTMLIFrameElement ? event.target.contentDocument?.activeElement : event.target instanceof Element ? event.target : null;
  return event.isComposing || event.keyCode === 229 || event.defaultPrevented || !!target?.closest('input,textarea,select,[contenteditable]:not([contenteditable=false]),[role=dialog],[role=menu]') || !!document.querySelector('[role=dialog]:not([hidden]),[aria-modal=true]');
}
export function artboardCreationReason(state: StudioState): string | undefined {
  if (!state.briefConfirmed) return 'Confirm the design brief in your agent conversation before creating artboards.';
  const variants = state.manifest?.variants ?? [];
  if (variants.reduce((count, variant) => count + variant.artboards.length, 0) >= 30) return '30 artboards maximum. Split this task.';
  if (variants.length > 1 && !variants.some(variant => variant.id === state.activeVariantId)) return 'Choose a design direction in Versions before creating an artboard.';
  return undefined;
}
export function newCanvasItem(type: 'text' | 'note', x: number, y: number, dark: boolean): CanvasItemV1 {
  return { id: crypto.randomUUID(), type, x, y, width: type === 'note' ? 180 : 320, text: '', style: type === 'note'
    ? { fontSize: 14, fontWeight: 'normal', color: '#5a4a2a', lineHeight: 1.4, backgroundColor: '#fef4a8', rotation: -2, paddingX: 16, paddingY: 14 }
    : { fontSize: 24, fontWeight: 'normal', color: dark ? '#ededed' : '#282828', lineHeight: 1.4 } };
}
export function newArtboard(state: StudioState, bounds: { x: number; y: number; width: number; height: number }): ArtboardDocumentV1 {
  return { schemaVersion: 1, id: crypto.randomUUID(), taskRevision: state.manifest!.taskRevision, artboardRevision: 0, name: 'Untitled artboard', semanticSlot: 'page', width: bounds.width, height: bounds.height, nodes: [], interactions: [], projectData: { dcCanvas: { x: bounds.x, y: bounds.y }, pages: [{ component: { type: 'wrapper', components: [] } }] } };
}
