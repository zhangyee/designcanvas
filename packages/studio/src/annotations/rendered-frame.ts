import type { ArtboardDocumentV1 } from '@designcanvas/core';
type RenderedArtboard = Pick<ArtboardDocumentV1, 'id' | 'artboardRevision' | 'taskRevision' | 'width' | 'height'>;
const rendered = new WeakMap<HTMLIFrameElement, RenderedArtboard & { body: HTMLElement }>();
/** Capture only after the editor has rendered this canonical document's body. */
export function recordRenderedFrame(frame: HTMLIFrameElement, document: ArtboardDocumentV1) {
  const body = frame.contentDocument?.body; if (!body) return;
  const { id, artboardRevision, taskRevision, width, height } = document;
  rendered.set(frame, { body, id, artboardRevision, taskRevision, width, height });
}
/** A URL/React prop change is not proof that a projection response has rendered. */
export function recordProjectionFrame(frame: HTMLIFrameElement, document: ArtboardDocumentV1) {
  const body = frame.contentDocument?.body;
  if (body?.getAttribute('data-dc-artboard-id') === document.id && body.getAttribute('data-dc-artboard-revision') === String(document.artboardRevision) && body.getAttribute('data-dc-task-revision') === String(document.taskRevision)) recordRenderedFrame(frame, document);
}
export function renderedFrame(frame: HTMLIFrameElement, current: ArtboardDocumentV1): RenderedArtboard | undefined {
  const value = rendered.get(frame);
  if (value && value.body === frame.contentDocument?.body && value.id === current.id && value.artboardRevision === current.artboardRevision && value.taskRevision === current.taskRevision && value.width === current.width && value.height === current.height) return value;
  return undefined;
}
