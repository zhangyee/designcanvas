import type { ArtboardDocumentV1 } from '@designcanvas/core';
export function setNavigation(document: ArtboardDocumentV1, triggerNodeId: string, targetArtboardId: string | undefined): ArtboardDocumentV1 {
  if (!document.nodes.some(node => node.id === triggerNodeId)) throw new Error('INVALID_INTERACTION_TRIGGER');
  return { ...document, interactions: [...document.interactions.filter(interaction => interaction.triggerNodeId !== triggerNodeId), ...(targetArtboardId ? [{ triggerNodeId, event: 'click' as const, action: { type: 'navigate' as const, targetArtboardId } }] : [])] };
}
export function navigationTarget(document: ArtboardDocumentV1, element: Element | null): string | undefined {
  for (let node = element; node; node = node.parentElement) {
    const id = node.getAttribute('data-dc-id');
    const link = document.interactions.find(interaction => interaction.triggerNodeId === id);
    if (link) return link.action.targetArtboardId;
  }
  return undefined;
}
