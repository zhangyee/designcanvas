import grapesjs from 'grapesjs';
import type { Editor, Component, CssRule } from 'grapesjs';
import type { ArtboardDocumentV1 } from '@designcanvas/core';
import { canonicalToGrapes, grapesToCanonical, captureAdapterMetadata, sessionRuleIdentity } from './adapter.js';
import { createStylesheetParser } from './stylesheets.js';
import { recordRenderedFrame } from '../annotations/rendered-frame.js';
export function createEditor(container: HTMLElement, document: ArtboardDocumentV1) {
  const editor: Editor = grapesjs.init({
    container, height: `${document.height}px`, width: `${document.width}px`,
    storageManager: false, fromElement: false, noticeOnUnload: false,
    telemetry: false, cssIcons: '',
    // Studio supplies its own chrome; Grapes' hidden default panels enable
    // component outlines even when the designer has selected nothing.
    panels: { defaults: [] },
    avoidInlineStyle: false, forceClass: false, keepUnusedStyles: true,
    parser: { optionsHtml: { allowScripts: false, allowUnsafeAttr: false, allowUnsafeAttrValue: false } },
    canvas: { scripts: [], styles: [] },
  });
  editor.on('canvas:frame:load:body', ({ el }: { el: HTMLIFrameElement }) => recordRenderedFrame(el, document));
  editor.Keymaps.remove('core:undo');
  editor.Keymaps.remove('core:redo');
  const project = canonicalToGrapes(document);
  const rawCss = typeof project.styles === 'string' ? project.styles : undefined;
  if (rawCss !== undefined) project.styles = [];
  const parseStylesheet = createStylesheetParser(editor, container.ownerDocument);
  editor.loadProjectData(project);
  if (rawCss !== undefined) editor.setStyle(parseStylesheet(rawCss));
  const adapterProject = () => ({
    ...editor.getProjectData(),
    // CSS models contain selector collections. Use their JSON serialization, then add a transport-only
    // live identity to distinguish repeated-selector cascade rules through deletes and reorders.
    styles: editor.Css.getAll().map((rule: CssRule) => ({ ...JSON.parse(JSON.stringify(rule.toJSON())), [sessionRuleIdentity]: rule.cid })),
  });
  const metadata = captureAdapterMetadata(document, adapterProject(), parseStylesheet);
  editor.on('component:add', (component: Component) => {
    if (component.get('type') === 'textnode' || component.is('wrapper')) return;
    const id = component.getAttributes()['data-dc-id'];
    let duplicate = false;
    editor.getWrapper()?.onAll(other => { if (other !== component && other.getAttributes()['data-dc-id'] === id) duplicate = true; });
    if (typeof id !== 'string' || duplicate) component.addAttributes({ 'data-dc-id': crypto.randomUUID() });
  });
  return { editor, toCanonical: () => grapesToCanonical(adapterProject(), metadata), destroy: () => editor.destroy() };
}
