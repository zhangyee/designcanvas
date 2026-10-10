// @vitest-environment jsdom
import { randomUUID } from 'node:crypto';
import { performance } from 'node:perf_hooks';
import { afterEach, expect, it } from 'vitest';
import { ArtboardDocumentV1Schema, type ArtboardDocumentV1 } from '@designcanvas/core';
import { createEditor } from '../packages/studio/src/editor/create-editor.js';
import { layerCommand } from '../packages/studio/src/editor/commands.js';
import { layerWarning } from '../packages/studio/src/canvas/selection.js';
import '../packages/studio/test/setup.js';

afterEach(() => { document.body.replaceChildren(); });
it.each([300, 1000, 3000])('measures real GrapesJS load/serialization/reload for %i layers and preserves exact IDs', layers => {
  const ids = Array.from({ length: layers }, () => randomUUID());
  const doc: ArtboardDocumentV1 = { schemaVersion: 1, id: randomUUID(), taskRevision: 1, artboardRevision: 1, name: 'Performance', semanticSlot: 'performance', width: 800, height: 600, nodes: ids.map(id => ({ id, hidden: false, locked: false })), interactions: [], projectData: { pages: [{ component: { type: 'wrapper', components: ids.map(id => ({ tagName: 'div', attributes: { 'data-dc-id': id }, style: { width: '10px', height: '10px', gap: '7.375px' }, components: [] })) } }], styles: [] } };
  const host = document.createElement('div'); document.body.append(host); const started = performance.now(); const active = createEditor(host, doc); const loaded = performance.now();
  try { const saved = active.toCanonical(); const serialized = performance.now(); active.editor.loadProjectData(active.editor.getProjectData()); const reloaded = performance.now();
    expect(saved.nodes.map(node => node.id)).toEqual(ids); expect(ArtboardDocumentV1Schema.safeParse(saved).success).toBe(true);
    expect(layerWarning(layers)).toBe(layers === 300 ? undefined : layers === 1000 ? 'PERFORMANCE_WARNING' : 'LAYER_LIMIT');
    if (layers === 3000) expect(() => layerCommand(saved, { type: 'create', kind: 'shape' })).toThrow('LAYER_LIMIT');
    else expect(layerCommand(saved, { type: 'create', kind: 'shape' }).nodes).toHaveLength(layers + 1);
    console.info(JSON.stringify({ benchmark: 'adapter', layers, loadMs: loaded - started, serializeMs: serialized - loaded, reloadMs: reloaded - serialized, bytes: Buffer.byteLength(JSON.stringify(saved)) }));
  } finally { active.destroy(); }
}, 90000);
