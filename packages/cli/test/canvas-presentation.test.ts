import { expect, it } from 'vitest';
import { canonicalCanvasSections, type ArtboardDocumentV1, type TaskReadView } from '@designcanvas/core';
import { captionRegions, createCaptionAtlas, presentationBounds } from '../src/export/canvas-presentation.js';
import { planCanvasPdf } from '../src/export/pdf.js';
import { validateExportOptions } from '../src/export/prepare.js';
const manifest = { name: '设计 & <script>alert(1)</script>', variants: [{ id: 'v1', name: '第一方案', artboards: [{ id: 'a', name: 'Home 首页' }] }, { id: 'v2', name: '第二方案', artboards: [{ id: 'b', name: 'Review 审阅' }] }] } as TaskReadView;
const docs = { a: { width: 200, height: 100, projectData: { dcCanvas: { x: -50, y: -30 } } }, b: { width: 300, height: 80, projectData: {} } } as unknown as Record<string, ArtboardDocumentV1>;
const metrics = (atlas: ReturnType<typeof createCaptionAtlas>) => atlas.slots.map((slot, index) => ({ index, x: slot.x, y: slot.y, width: Math.min(slot.width, 180), height: slot.height }));
it.each(['dark', 'light', 'warm'] as const)('preserves canonical mixed positions, inverse zoom and %s framing from measured extents', theme => {
  const sections = canonicalCanvasSections(manifest, docs, .5);
  const atlas = createCaptionAtlas(sections, manifest, ['a', 'b'], { theme, zoom: .5 });
  const regions = captionRegions(atlas, metrics(atlas));
  expect(atlas.captureScale).toBe(2);
  expect(regions[0]!.rectangle).toEqual({ x: -50, y: -220, width: 360, height: 120 });
  expect(regions[1]!.rectangle).toEqual({ x: -50, y: -86, width: 200, height: 48 });
  expect(sections[1]!.boards[0]!.y).toBe(420);
  const bounds = presentationBounds(sections.flatMap(section => section.boards), regions, .5);
  expect(planCanvasPdf(bounds)).toMatchObject({ x: -114, y: -284, scale: 1, pageSize: { width: 538, height: 848 } });
  expect(atlas.html).toContain('设计 &amp; &lt;script&gt;alert(1)&lt;/script&gt;'); expect(atlas.html).not.toContain('<script>');
  expect(atlas.background).toBe({ dark: '#171717', light: '#ededeb', warm: '#f0eee9' }[theme]);
});
it('uses measured title widths instead of a fake 600px frame, and caps the whole scene once', () => {
  const sections = canonicalCanvasSections(manifest, docs, .1);
  const atlas = createCaptionAtlas(sections, manifest, ['a'], { theme: 'dark', zoom: .1 });
  const regions = captionRegions(atlas, metrics(atlas));
  expect(planCanvasPdf(presentationBounds([sections[0]!.boards[0]!], regions, .1)).pageSize.width).toBe(2440);
  const far = { x: 30000, y: 100, width: 100, height: 100 };
  const planned = planCanvasPdf(presentationBounds([sections[0]!.boards[0]!, far], regions, .1));
  expect(planned.pageSize.width).toBe(14400); expect(planned.scale).toBeLessThan(1);
});
it('bounds a maximum-size atlas independently of the world extent', () => {
  const variants = Array.from({ length: 30 }, (_, index) => ({ id: `v${index}`, name: '方案'.repeat(400), artboards: [{ id: `b${index}`, name: '画板'.repeat(400) }] }));
  const task = { ...manifest, variants } as TaskReadView;
  const documents = Object.fromEntries(variants.map(variant => [variant.artboards[0]!.id, { width: 1e8, height: 100, projectData: {} }])) as Record<string, ArtboardDocumentV1>;
  const atlas = createCaptionAtlas(canonicalCanvasSections(task, documents, 8), task, variants.map(variant => variant.artboards[0]!.id), { theme: 'light', zoom: 8 });
  expect(atlas.slots).toHaveLength(60);
  expect(atlas.captureScale).toBe(1);
  expect(atlas.width * atlas.height * atlas.captureScale ** 2).toBeLessThanOrEqual(64_000_000);
});
it.each(['index', 'x', 'y', 'width', 'height'])('rejects untrusted caption metric %s before composing', field => {
  const atlas = createCaptionAtlas(canonicalCanvasSections(manifest, docs), manifest, ['a'], { theme: 'dark', zoom: 1 });
  const value = metrics(atlas); Object.assign(value[0]!, { [field]: 999999 });
  expect(() => captionRegions(atlas, value)).toThrowError(expect.objectContaining({ code: 'INVALID_CAPTION_METRICS' }));
});
it.each([
  ['png', 'canvas', { theme: 'dark', zoom: 1 }], ['pdf', 'pages', { theme: 'dark', zoom: 1 }], ['pdf', undefined, { theme: 'dark', zoom: 1 }],
  ['pdf', 'canvas', null], ['pdf', 'canvas', { theme: 'dark', zoom: Infinity }], ['pdf', 'canvas', { theme: 'dark', zoom: .09 }], ['pdf', 'canvas', { theme: 'dark', zoom: 8.01 }], ['pdf', 'canvas', { theme: 'dark', zoom: 1, script: true }],
])('rejects presentation outside its valid PDF canvas contract (%s %s %j)', (format, pdfLayout, canvasPresentation) => {
  expect(() => validateExportOptions({ taskId: 'task', scale: 1, outputDirectory: '/tmp/unused', pdfLayout, canvasPresentation } as never, format as 'pdf' | 'png')).toThrowError(expect.objectContaining({ code: 'INVALID_INPUT' }));
});
