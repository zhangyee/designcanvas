import type { ArtboardDocumentV1 } from '../../src/index.js';

export const artboardId = '10000000-0000-4000-8000-000000000001';
export const nodeId = '20000000-0000-4000-8000-000000000001';
export const goldenArtboard: ArtboardDocumentV1 = {
  schemaVersion: 1, id: artboardId, taskRevision: 7, artboardRevision: 3,
  name: 'Payment & review', semanticSlot: 'checkout/payment', width: 390.125, height: 844.5,
  nodes: [{ id: nodeId, locked: true, hidden: false, semanticRole: 'heading' }], interactions: [],
  projectData: {
    pages: [{ component: { tagName: 'h1', attributes: { 'data-dc-id': nodeId, title: 'A "quote"' }, style: { gap: '7.375px', display: 'grid', '--accent': '#123456' }, dcStyleOrder: ['--accent', 'display', 'gap'], components: [{ type: 'textnode', content: 'Pay <now> & review' }] } }],
    styles: [{ selectors: [{ name: 'h1', type: 3 }], state: 'hover', style: { color: 'var(--accent)', 'grid-template-columns': '1fr 2fr' } }],
  },
};

// Hand-authored independently of the projector. Newlines, escaping, ordering and exact decimals are intentional.
export const goldenProjectionLiteral = '<!doctype html>\n<html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src \'none\'; img-src \'self\' data: blob:; font-src \'self\' data: blob:; style-src \'unsafe-inline\'; script-src \'none\'; connect-src \'none\'; frame-src \'none\'; object-src \'none\'; base-uri \'none\'; form-action \'none\'"><title>Payment &amp; review</title><style>html,body{margin:0;padding:0}body{width:390.125px;height:844.5px;overflow:hidden}\nh1:hover{color:var(--accent);grid-template-columns:1fr 2fr}</style></head><body data-dc-artboard-id="10000000-0000-4000-8000-000000000001" data-dc-artboard-revision="3" data-dc-task-revision="7"><h1 data-dc-id="20000000-0000-4000-8000-000000000001" data-dc-locked="true" data-dc-role="heading" style="--accent:#123456;display:grid;gap:7.375px" title="A &quot;quote&quot;">Pay &lt;now&gt; &amp; review</h1></body></html>\n';
