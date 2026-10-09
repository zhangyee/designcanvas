import { expect, it } from 'vitest';
import * as core from '../src/index.js';
import { elements } from './html-fixture.js';
import { goldenArtboard, nodeId } from './fixtures/golden-artboards.js';

const input = { name: 'Import', semanticSlot: 'import', width: 390.125, height: 844.5 };
it('assigns unique UUIDs and preserves them across projection/import, including metadata and logical size', () => {
  const first = core.importArtboardHtml({ ...input, html: '<div><h1>Title</h1><p>Body &amp; text</p></div>' });
  expect(first.nodes).toHaveLength(3);
  expect(new Set(first.nodes.map(node => node.id)).size).toBe(3);
  first.nodes.forEach(node => expect(core.UuidSchema.safeParse(node.id).success).toBe(true));
  const html = core.projectArtboard(first);
  const second = core.importArtboardHtml({ ...input, id: first.id, html });
  expect(second.nodes).toEqual(first.nodes);
  expect(second.width).toBe(390.125); expect(second.height).toBe(844.5);
  const golden = core.importArtboardHtml({ ...input, html: core.projectArtboard(goldenArtboard) });
  expect(golden.nodes).toEqual(goldenArtboard.nodes);
});
it.each([`<div data-dc-id="invalid"></div>`, `<div data-dc-id="${nodeId}"><span data-dc-id="${nodeId}"></span></div>`])('rejects invalid or repeated imported stable identities: %s', html => {
  expect(() => core.importArtboardHtml({ ...input, html })).toThrowError(expect.objectContaining({ code: 'INVALID_NODE_ID' }));
});
const copyNodeId = 'aa000000-0000-4000-8000-000000000001';
it.each([`"${copyNodeId}"`, copyNodeId])('creates fresh identities on copies and rewrites CSS selector values %s', selectorValue => {
  const original = core.importArtboardHtml({ ...input, html: `<style>[data-dc-id=${selectorValue}]:focus{gap:3.125px}</style><div data-dc-id="${copyNodeId}">Copy</div>` });
  const copy = core.importArtboardHtml({ ...input, html: core.projectArtboard(original), mode: 'copy' });
  expect(copy.id).not.toBe(original.id); expect(copy.nodes[0]!.id).not.toBe(copyNodeId);
  const output = core.projectArtboard(copy);
  expect(output).not.toContain(copyNodeId); expect(output).toContain(copy.nodes[0]!.id); expect(output).toContain(':focus{gap:3.125px}');
});
it('keeps safe SVG geometry editable, with stable identities', () => {
  const document = core.importArtboardHtml({ ...input, html: '<svg viewBox="0 0 24 24"><path d="M1 2 L3 4" fill="#123456"></path></svg>' });
  expect(document.nodes).toHaveLength(2);
  expect(elements(core.projectArtboard(document)).find(node => node.tagName === 'svg')!.attrs).toContainEqual({ name: 'viewBox', value: '0 0 24 24' });
});
it('preserves hidden original layout properties and UUID case through round trips', () => {
  const id = 'AA000000-0000-4000-8000-000000000001';
  const first = core.importArtboardHtml({ ...input, html: `<style>[data-dc-id="${id}"]{color:red}</style><div data-dc-id="${id}" data-dc-hidden="true" style="display:grid;gap:7.375px">Hidden</div>` });
  expect(first.nodes[0]!.id).toBe(id);
  const html = core.projectArtboard(first);
  const second = core.importArtboardHtml({ ...input, id: first.id, html });
  expect(second.nodes).toEqual(first.nodes);
  expect(core.projectArtboard(second)).toBe(html);
});
it('preserves shorthand precedence and duplicate inline declarations, including important', () => {
  const first = core.importArtboardHtml({ ...input, html: '<div style="margin-left:7.375px;margin:0;color:red!important;color:blue">Precise</div>' });
  const output = core.projectArtboard(first);
  expect(output).toContain('margin-left:7.375px;margin:0');
  expect(output).toContain('color:red!important;color:blue');
});
it('keeps interleaved duplicate inline declarations in their original cascade order', () => {
  const document = core.importArtboardHtml({ ...input, html: '<div style="margin:0;margin-left:7.375px;margin:2px">Precise</div>' });
  expect(core.projectArtboard(document)).toContain('margin:0;margin-left:7.375px;margin:2px');
});
it('enforces the canonical 3000-node import limit', () => {
  expect(() => core.importArtboardHtml({ ...input, html: '<span></span>'.repeat(3000) })).not.toThrow();
  expect(() => core.importArtboardHtml({ ...input, html: '<span></span>'.repeat(3001) })).toThrow();
});
it('preserves explicit HTML body styles on the canonical wrapper', () => {
  const document = core.importArtboardHtml({ ...input, html: '<html><body class="canvas" style="padding:7.375px;background:#123456"><span>Body</span></body></html>' });
  const output = core.projectArtboard(document);
  expect(output).toContain('padding:7.375px;background:#123456');
  expect(output).toContain('class="canvas"');
  expect(document.nodes).toHaveLength(1);
});
it.each([
  'place-items:center;align-items:start',
  'top:10px;inset:0',
  'columns:2;column-count:3',
  'margin-inline-start:12.375px;margin-left:3.125px',
  'overflow-wrap:anywhere;word-wrap:normal',
  'place-self:center;align-self:start',
])('preserves every imported declaration in source order without shorthand-family guesses: %s', style => {
  const document = core.importArtboardHtml({ ...input, html: `<div style="${style}">Cascade</div>` });
  const div = elements(core.projectArtboard(document)).find(element => element.tagName === 'div')!;
  expect(div.attrs.find(attribute => attribute.name === 'style')!.value).toBe(style);
});
it.each([`"${copyNodeId}"`, copyNodeId])('rewrites CSS-escaped stable-ID attribute names on copies: %s', selectorValue => {
  const original = core.importArtboardHtml({ ...input, html: `<style>[data-dc-\\69 d=${selectorValue}]:focus{gap:3.125px}</style><div data-dc-id="${copyNodeId}">Copy</div>` });
  const copy = core.importArtboardHtml({ ...input, html: core.projectArtboard(original), mode: 'copy' });
  const output = core.projectArtboard(copy);
  expect(output).not.toContain(copyNodeId);
  expect(output).toContain(`="${copy.nodes[0]!.id}"]:focus{gap:3.125px}`);
});
