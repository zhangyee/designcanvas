import type { ArtboardDocumentV1 } from '@designcanvas/core';
import { goldenArtboard, nodeId } from '../../../core/test/fixtures/golden-artboards.js';
export { goldenArtboard };
export const wrapperArtboard: ArtboardDocumentV1 = {
  ...structuredClone(goldenArtboard),
  projectData: {
    pages: [{ id: 'main', component: { type: 'wrapper', attributes: { id: 'canvas', 'data-dc-id': nodeId }, style: { display: 'grid', gap: '7.375px', '--accent': '#123456', padding: '3.125px' }, dcStyleOrder: ['padding', 'display', 'gap', '--accent'], components: [{ type: 'textnode', content: 'Wrapper text' }] } }],
    styles: ':root{--gap:7.375px}#canvas:hover{gap:var(--gap)}@media(min-width:390.125px){#canvas{grid-template-columns:1fr 2fr}}',
  },
};
export const orderedRuleArtboard: ArtboardDocumentV1 = {
  ...structuredClone(goldenArtboard), name: 'Ordered CSS rules',
  projectData: {
    ...structuredClone(goldenArtboard.projectData),
    styles: [
      { selectors: [{ name: 'h1', type: 3 }], state: 'hover', style: { margin: '0', gap: '7.375px' }, dcStyleOrder: ['gap', 'margin'] },
      { selectors: [{ name: 'button', type: 3 }], state: 'focus', style: { 'margin-left': '3.125px', margin: '1px', '--accent': '#123456' }, dcStyleOrder: ['--accent', 'margin', 'margin-left'] },
    ],
  },
};
export const goldenCorpus = [goldenArtboard, wrapperArtboard, orderedRuleArtboard];
