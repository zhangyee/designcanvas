import { afterEach, expect, it } from 'vitest';
import { canonicalToGrapes, grapesToCanonical } from '../src/editor/adapter.js';
import { createEditor } from '../src/editor/create-editor.js';
import { goldenCorpus, wrapperArtboard } from './fixtures/golden-corpus.js';
import { orderedRuleArtboard } from './fixtures/golden-corpus.js';
import { goldenArtboard } from './fixtures/golden-corpus.js';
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
