import { afterEach, expect, it } from 'vitest';
import { canonicalToGrapes, grapesToCanonical } from '../src/editor/adapter.js';
import { createEditor } from '../src/editor/create-editor.js';
import { goldenCorpus, wrapperArtboard } from './fixtures/golden-corpus.js';
import { orderedRuleArtboard } from './fixtures/golden-corpus.js';
import { goldenArtboard } from './fixtures/golden-corpus.js';
import { importArtboardHtml, projectArtboard } from '@designcanvas/core';
import type { JsonValue } from '@designcanvas/core';
const editors: ReturnType<typeof createEditor>[] = [];
afterEach(() => { editors.splice(0).forEach(editor => editor.destroy()); document.body.innerHTML = ''; });
function mount(doc = wrapperArtboard) {
  const container = document.createElement('div'); document.body.append(container);
  const editor = createEditor(container, doc); editors.push(editor); return editor;
}
it.each(goldenCorpus)('round-trips canonical content without mutating the input: $name', doc => {
  const before = JSON.stringify(doc);
  expect(grapesToCanonical(canonicalToGrapes(doc), doc)).toEqual(doc);
  expect(JSON.stringify(doc)).toBe(before);
});
it.each(goldenCorpus)('preserves the byte-stable corpus through real GrapesJS loading and serialization: $name', doc => {
  const editor = mount(doc);
  expect(JSON.stringify(editor.toCanonical())).toBe(JSON.stringify(doc));
  expect(editor.editor.getHtml()).toContain('data-dc-id');
  expect(editor.editor.getCss()).toContain('7.375px');
});
it('preserves SVG canonical identities and geometry when editing an inline shape through GrapesJS', () => {
  const doc = importArtboardHtml({ name: 'Icon', semanticSlot: 'icon', width: 100, height: 100, html: '<svg viewBox="0 0 24 24"><path d="M1 2 L3 4"/></svg>' });
  const active = mount(doc);
  expect(active.toCanonical()).toEqual(doc);
  const path = active.editor.getWrapper()!.components().at(0)!.components().at(0)!;
  path.addAttributes({ d: 'M1 2 L12 16' });
  const edited = active.toCanonical();
  expect(edited.nodes).toEqual(doc.nodes);
  expect(JSON.stringify(edited.projectData)).not.toMatch(/"type":"svg(?:-in)?"/);
  expect(projectArtboard(edited)).toContain('d="M1 2 L12 16"');
});
it('captures actual edits without restoring old styles, node metadata or raw CSS', () => {
  const editor = mount();
  const wrapper = editor.editor.getWrapper()!;
  wrapper.addStyle({ gap: '9.125px' });
  const output = editor.toCanonical();
  expect(output.projectData.styles).toBe(wrapperArtboard.projectData.styles);
  const component = (output.projectData.pages as { component: Record<string, unknown> }[])[0]!.component;
  expect(component.style).toMatchObject({ gap: '9.125px', '--accent': '#123456', display: 'grid' });
  expect(component.dcStyleOrder).toEqual(['padding', 'display', 'gap', '--accent']);
  expect(component.attributes).not.toHaveProperty('style');
  expect(output.nodes).toEqual(wrapperArtboard.nodes);
  expect(output.projectData).not.toEqual(wrapperArtboard.projectData);
});
it('does not resurrect deleted components or their metadata and honors real component reordering', () => {
  const doc = structuredClone(goldenArtboard);
  const first = (doc.projectData.pages as { component: Record<string, JsonValue> }[])[0]!.component;
  const secondId = '20000000-0000-4000-8000-000000000002';
  doc.projectData.pages = [{ component: { type: 'wrapper', components: [first, { tagName: 'p', attributes: { 'data-dc-id': secondId }, content: 'Second' }] } }];
  doc.nodes.push({ id: secondId, locked: false, hidden: true, semanticRole: 'second' });
  const active = mount(doc); const root = active.editor.getWrapper()!;
  root.components().at(1)!.move(root, { at: 0 });
  const moved = active.toCanonical();
  expect(JSON.stringify(moved.projectData.pages)).toMatch(/Second.*h1/);
  root.components().at(1)!.remove();
  expect(active.toCanonical().nodes).toEqual([{ id: secondId, locked: false, hidden: true, semanticRole: 'second' }]);
  expect(JSON.stringify(active.toCanonical().projectData)).not.toContain('Pay <now>');
});
it('assigns new stable identities to cloned subtrees without changing the original node', () => {
  const active = mount(goldenArtboard); const root = active.editor.getWrapper()!;
  root.append(root.components().at(0)!.clone());
  const output = active.toCanonical();
  expect(output.nodes).toHaveLength(2);
  expect(output.nodes[0]).toEqual(goldenArtboard.nodes[0]);
  expect(output.nodes[1]!.id).not.toBe(goldenArtboard.nodes[0]!.id);
  expect(active.toCanonical().nodes[1]!.id).toBe(output.nodes[1]!.id);
});
it('persists stylesheet edits and deletions instead of restoring raw baseline CSS', () => {
  const active = mount();
  active.editor.Css.setRule('#canvas:hover', { gap: '11.875px' });
  const output = active.toCanonical();
  expect(JSON.stringify(output.projectData.styles)).toContain('11.875px');
  active.editor.Css.clear();
  expect(active.toCanonical().projectData.styles).toEqual([]);
});
it('removes a deleted single canonical root instead of resurrecting it through the synthesized wrapper', () => {
  const active = mount(goldenArtboard);
  active.editor.getWrapper()!.components().at(0)!.remove();
  const output = active.toCanonical();
  expect(output.nodes).toEqual([]);
  expect(JSON.stringify(output.projectData)).not.toContain('Pay <now>');
  expect((output.projectData.pages as { component: { type: string; components: unknown[] } }[])[0]!.component).toMatchObject({ type: 'wrapper', components: [] });
});
it('does not load executable extensions, arbitrary remote assets or active HTML from canonical project fields', () => {
  const doc = structuredClone(goldenArtboard);
  doc.projectData.assets = [{ src: 'https://external.example/missing.png' }];
  const component = (doc.projectData.pages as { component: Record<string, unknown> }[])[0]!.component;
  component.script = 'window.bad = true';
  component.content = '<script>window.bad = true</script><img src="https://external.example/missing.png"><b>Safe</b>';
  component.attributes = { 'data-dc-id': goldenArtboard.nodes[0]!.id, onclick: 'window.bad=true' };
  const project = canonicalToGrapes(doc);
  expect(JSON.stringify(project)).not.toContain('window.bad');
  expect(JSON.stringify(project)).not.toContain('external.example');
  expect(JSON.stringify(project)).toContain('Safe');
});
it('preserves the surviving stylesheet rule order metadata when a preceding rule is deleted', () => {
  const active = mount(orderedRuleArtboard);
  active.editor.Css.remove(active.editor.Css.getAll().at(0)!);
  expect(active.toCanonical().projectData.styles).toEqual([(orderedRuleArtboard.projectData.styles as JsonValue[])[1]]);
});
it('retains inline component style ownership when editing an ordinary element', () => {
  const active = mount(goldenArtboard);
  active.editor.getWrapper()!.components().at(0)!.addStyle({ gap: '17.875px' });
  const output = active.toCanonical();
  expect((output.projectData.pages as { component: { style: Record<string, string> } }[])[0]!.component.style.gap).toBe('17.875px');
  expect(JSON.stringify(output.projectData.styles)).not.toMatch(/"c\d+"/);
});
it('restores a removed node through session undo without replacing its stable identity or metadata', () => {
  const active = mount(goldenArtboard);
  active.editor.UndoManager.clear();
  active.editor.getWrapper()!.components().at(0)!.remove();
  expect(active.toCanonical().nodes).toEqual([]);
  active.editor.UndoManager.undo();
  expect(active.toCanonical()).toEqual(goldenArtboard);
});
it.each(['edit', 'delete'] as const)('uses normalized child text as the single canonical representation after a legacy content %s', action => {
  const doc = structuredClone(goldenArtboard);
  const source = (doc.projectData.pages as { component: Record<string, JsonValue> }[])[0]!.component;
  delete source.components; source.content = 'Original';
  const active = mount(doc); const element = active.editor.getWrapper()!.components().at(0)!;
  const text = element.components().at(0)!;
  if (action === 'edit') text.set('content', 'Edited'); else text.remove();
  const output = active.toCanonical();
  const component = (output.projectData.pages as { component: Record<string, unknown> }[])[0]!.component;
  expect(component).not.toHaveProperty('content');
  expect(projectArtboard(output)).not.toContain('Original');
  if (action === 'edit') expect(projectArtboard(output).match(/Edited/g)).toHaveLength(1);
  else expect(component.components ?? []).toEqual([]);
});
it.each([
  { selectorsAdd: 'h1{}body{background-image:url(https://external.example/leak.png)}/*' },
  { selectors: 'h1{}body{background-image:url(https://external.example/leak.png)}/*' },
  { state: 'hover{}body{background-image:url(https://external.example/leak.png)}/*' },
  { atRuleType: 'media', mediaText: '(min-width:1px){}body{background-image:url(https://external.example/leak.png)}/*' },
  { atRuleType: 'media{}body{background-image:url(https://external.example/leak.png)}/*', mediaText: '(min-width:1px)' },
])('rejects serialized stylesheet syntax injection before loading the real editor: %j', injection => {
  const doc = structuredClone(goldenArtboard);
  doc.projectData.styles = [{ selectors: 'h1', style: { color: 'red' }, ...injection }];
  const active = mount(doc);
  const css = active.editor.getCss()!;
  expect(css).not.toContain('external.example');
  expect(css).not.toContain('background-image');
  expect(css).not.toContain('body{');
});
it('preserves meaningful edits to a synthesized wrapper while retaining its canonical child', () => {
  const active = mount(goldenArtboard); const wrapper = active.editor.getWrapper()!;
  wrapper.addAttributes({ title: 'Edited canvas' }); wrapper.addStyle({ padding: '19.875px' });
  const output = active.toCanonical();
  const component = (output.projectData.pages as { component: Record<string, unknown> }[])[0]!.component;
  expect(component).toMatchObject({ type: 'wrapper', attributes: { title: 'Edited canvas' }, style: { padding: '19.875px' } });
  expect(projectArtboard(output)).toContain('padding:19.875px');
  expect(projectArtboard(output)).toContain('Pay &lt;now&gt; &amp; review');
  expect(output.nodes).toEqual(goldenArtboard.nodes);
});
it('keeps a valid stylesheet sibling authoritative after stripping an injected predecessor', () => {
  const doc = structuredClone(goldenArtboard);
  doc.projectData.styles = [
    { selectorsAdd: 'h1{}body{background-image:url(https://external.example/leak.png)}/*', style: { color: 'red' } },
    { selectors: [{ name: 'h1', type: 3 }], state: 'hover', style: { color: 'blue' }, dcStyleOrder: ['color'] },
  ];
  const active = mount(doc); active.editor.Css.setRule('h1:hover', { color: 'green' });
  expect(projectArtboard(active.toCanonical())).toContain('h1:hover{color:green}');
  expect(projectArtboard(active.toCanonical())).not.toContain('external.example');
});
it('retains valid serialized pseudo states and media rules through complete stylesheet sanitation', () => {
  const doc = structuredClone(goldenArtboard);
  doc.projectData.styles = [
    { selectors: [{ name: 'h1', type: 3 }], state: 'hover', style: { gap: '7.375px' } },
    { selectors: [{ name: 'h1', type: 3 }], state: 'focus', style: { outline: '1.25px solid' } },
    { selectors: [{ name: 'h1', type: 3 }], atRuleType: 'media', mediaText: '(min-width:390.125px)', style: { display: 'grid', 'grid-template-columns': '1fr 2fr', gap: '3.125px' } },
  ];
  const active = mount(doc); const css = active.editor.getCss()!;
  expect(css).toContain('h1:hover{gap:7.375px;}');
  expect(css).toContain('h1:focus{outline:1.25px solid;}');
  expect(css).toContain('@media (min-width:390.125px)');
  expect(css).toContain('grid-template-columns:1fr 2fr;gap:3.125px;');
  expect(active.toCanonical()).toEqual(doc);
});
it('preserves selector-list source correspondence when editing a subsequent real Grapes rule', () => {
  const doc = structuredClone(goldenArtboard);
  doc.projectData.styles = [
    { selectors: '.a,.b', style: { color: 'red', gap: '7.375px' }, dcStyleOrder: ['gap', 'color'] },
    { selectors: '.c', style: { color: 'blue' }, dcStyleOrder: ['color'] },
  ];
  const active = mount(doc);
  expect(active.toCanonical()).toEqual(doc);
  active.editor.Css.setRule('.c', { color: 'green' });
  const output = active.toCanonical();
  const projection = projectArtboard(output);
  expect(projection).toContain('.c{color:green}');
  expect(projection).not.toContain('.c{color:blue}');
  expect(projection).toContain('.a'); expect(projection).toContain('.b');
  expect(projection).toContain('gap:7.375px;color:red');
  expect(JSON.stringify(output)).not.toContain('dcSessionRuleId');
});
it('preserves expansion metadata through real rule deletion and reordering without restoring grouped selectors', () => {
  const doc = structuredClone(goldenArtboard);
  doc.projectData.styles = [
    { selectors: '.a,.b', style: { color: 'red', gap: '7.375px' }, dcStyleOrder: ['gap', 'color'] },
    { selectors: '.c', state: 'hover', atRuleType: 'media', mediaText: '(min-width:390.125px)', style: { color: 'blue' }, dcStyleOrder: ['color'] },
  ];
  const active = mount(doc);
  active.editor.Css.remove(active.editor.Css.getRule('.a')!);
  const rules = active.editor.Css.getAll(); rules.reset([...rules.models].reverse());
  const output = active.toCanonical(); const projection = projectArtboard(output);
  expect(projection).not.toContain('.a');
  expect(projection).toContain('.b{gap:7.375px;color:red}');
  expect(projection).toContain('@media (min-width:390.125px){.c:hover{color:blue}}');
  expect(projection.indexOf('.c:hover')).toBeLessThan(projection.indexOf('.b{'));
  expect((output.projectData.styles as Record<string, JsonValue>[])[1]!.dcStyleOrder).toEqual(['gap', 'color']);
});
it('retains repeated-selector cascade sources when a separate rule changes', () => {
  const doc = structuredClone(goldenArtboard);
  doc.projectData.styles = [
    { selectors: '.a', style: { color: 'red', gap: '7.375px' }, dcStyleOrder: ['gap', 'color'] },
    { selectors: '.a', style: { color: 'blue' }, dcStyleOrder: ['color'] },
    { selectors: '.c', style: { color: 'yellow' } },
  ];
  const active = mount(doc); active.editor.Css.setRule('.c', { color: 'green' });
  const output = active.toCanonical(); const projection = projectArtboard(output);
  expect(projection).toContain('gap:7.375px');
  expect(projection).toContain('color:blue');
  expect(projection).toContain('.c{color:green}');
  expect(output.projectData.styles).toEqual([doc.projectData.styles[0], doc.projectData.styles[1], { selectors: '.c', style: { color: 'green' } }]);
  expect(JSON.stringify(output)).not.toContain('dcSessionRuleId');
});
