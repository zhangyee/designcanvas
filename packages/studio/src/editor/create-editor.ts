import grapesjs from 'grapesjs';
import type { Editor, Component } from 'grapesjs';
import type { ArtboardDocumentV1 } from '@designcanvas/core';
import { canonicalToGrapes, grapesToCanonical } from './adapter.js';
export function createEditor(container: HTMLElement, document: ArtboardDocumentV1) {
  const editor: Editor = grapesjs.init({
    container, height: `${document.height}px`, width: `${document.width}px`,
    storageManager: false, fromElement: false, noticeOnUnload: false,
    avoidInlineStyle: false, forceClass: false, keepUnusedStyles: true,
    parser: { optionsHtml: { allowScripts: false, allowUnsafeAttr: false, allowUnsafeAttrValue: false } },
    canvas: { scripts: [], styles: [] },
  });
  const project = canonicalToGrapes(document);
  const rawCss = typeof project.styles === 'string' ? project.styles : undefined;
  if (rawCss !== undefined) project.styles = [];
  editor.loadProjectData(project);
  if (rawCss !== undefined) editor.setStyle(rawCss);
  const metadata = { document: structuredClone(document), loadedProject: structuredClone(editor.getProjectData()) };
  editor.on('component:add', (component: Component) => {
    if (component.get('type') === 'textnode' || component.is('wrapper')) return;
    const id = component.getAttributes()['data-dc-id'];
    let duplicate = false;
    editor.getWrapper()?.onAll(other => { if (other !== component && other.getAttributes()['data-dc-id'] === id) duplicate = true; });
    if (typeof id !== 'string' || duplicate) component.addAttributes({ 'data-dc-id': crypto.randomUUID() });
  });
  return { editor, toCanonical: () => grapesToCanonical(editor.getProjectData(), metadata), destroy: () => editor.destroy() };
}
