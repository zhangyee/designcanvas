import { test, expect } from '@playwright/test';
import { mkdir, writeFile } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { PDFDocument, PDFName, PDFDict, PDFRawStream, PDFArray, decodePDFRawStream } from 'pdf-lib';
import { canonicalCanvasSections, type ArtboardDocumentV1, type TaskReadView } from '@designcanvas/core';
import { createCaptionAtlas, captionMetricsExpression, captionRegions, presentationBounds } from '../../cli/src/export/canvas-presentation.js';
import { composeCanvasPdf, planCanvasPdf } from '../../cli/src/export/pdf.js';

function rawImage(doc: PDFDocument, reference: Parameters<PDFDocument['context']['lookup']>[0]): PDFRawStream {
  const stream = doc.context.lookup(reference);
  if (!(stream instanceof PDFRawStream)) throw new Error('Expected a PDF image stream');
  return stream;
}

// Browser raster evidence, independent of the fake Orca native-flow fixtures.
for (const theme of ['dark', 'light'] as const) test(`real browser renders bounded Unicode caption atlas into ${theme} canvas PDF`, async ({ browser }) => {
  const context = await browser.newContext({ deviceScaleFactor: 2 });
  const page = await context.newPage();
  const task = { name: '支付体验 · Checkout design', variants: [{ id: 'v', name: '第一方案 · A considered flow', artboards: [{ id: 'a', name: '01 首页 · Home' }, { id: 'b', name: '02 核对订单 · Review a long order name that should end with an ellipsis' }] }] } as TaskReadView;
  const docs = { a: { width: 390, height: 500, projectData: { dcCanvas: { x: -30, y: 20 } } }, b: { width: 440, height: 420, projectData: { dcCanvas: { x: 408, y: 80 } } } } as unknown as Record<string, ArtboardDocumentV1>;
  const sections = canonicalCanvasSections(task, docs, .5);
  const atlas = createCaptionAtlas(sections, task, ['a', 'b'], { theme, zoom: .5 });
  const directory = resolve('docs/superpowers/plans/2026-11-16-canvas-pdf-visual-fidelity');
  try {
    await page.setViewportSize({ width: atlas.width, height: atlas.height });
    await page.setContent(atlas.html); await page.evaluate(() => document.fonts.ready);
    const metrics = JSON.parse(await page.evaluate(captionMetricsExpression) as string);
    const regions = captionRegions(atlas, metrics);
    const heading = regions[0]!;
    expect(heading.source.width).toBeGreaterThan(300); expect(heading.source.width).toBeLessThan(600);
    expect(regions[1]!.source.width).toBeLessThan(195); expect(regions[2]!.source.width).toBe(220);
    const styles = await page.locator('[data-caption] .title').evaluate(element => { const style = getComputedStyle(element); return { fontSize: style.fontSize, weight: style.fontWeight, color: style.color, letterSpacing: style.letterSpacing }; });
    expect(styles).toEqual({ fontSize: '28px', weight: '600', color: theme === 'dark' ? 'rgba(255, 255, 255, 0.9)' : 'rgba(40, 30, 20, 0.85)', letterSpacing: '-0.4px' });
    await mkdir(directory, { recursive: true });
    const png = await page.screenshot({ path: join(directory, `synthetic-${theme}-atlas.png`) });
    const boards = sections.flatMap(section => section.boards);
    const sources = [];
    for (const [index, rectangle] of boards.entries()) {
      await page.setViewportSize({ width: rectangle.width, height: rectangle.height });
      await page.setContent(`<style>body{margin:0;padding:28px;background:#fff;color:#29272d;font:16px system-ui}h1{font-size:27px;line-height:1.2;margin:24px 0}.card{margin:24px 0;padding:20px;border-radius:14px;background:#f4f2ef}.button{margin-top:32px;background:#3b579f;color:white;padding:16px;border-radius:12px}</style><small>ATELIER / SHOP</small><h1>${index ? '核对订单<br>Review your order' : '日常之美<br>Objects for everyday'}</h1><div class=card><strong>${index ? 'Ceramic coffee set' : 'A quiet morning'}</strong><p>${index ? 'Two cups · Warm ivory' : 'Thoughtfully made essentials.'}</p><p>$48.00</p></div><div class=button>${index ? 'Confirm order →' : 'Explore collection →'}</div>`);
      sources.push({ png: await page.screenshot(), rectangle, logicalSize: rectangle, pageSize: rectangle, captureScale: 2 as const });
    }
    const plan = planCanvasPdf(presentationBounds(boards, regions, .5));
    const bytes = await composeCanvasPdf(sources, plan, { atlas, png, regions });
    await writeFile(join(directory, `synthetic-${theme}.pdf`), bytes);
    const pdf = await PDFDocument.load(bytes); expect(pdf.getPageCount()).toBe(1); expect(pdf.getPage(0).getSize()).toEqual(plan.pageSize);
    const resources = pdf.getPage(0).node.Resources()!.lookup(PDFName.of('XObject'));
    // A shared atlas and its soft mask, plus two unchanged artboard rasters.
    expect(pdf.context.enumerateIndirectObjects().filter(([, value]) => 'dict' in value && (value as any).dict.get(PDFName.of('Subtype'))?.toString() === '/Image')).toHaveLength(4);
    expect(resources).toBeDefined();
    await page.setContent(createCaptionAtlas(sections.map(section => ({ ...section, title: '长标题'.repeat(100), subtitle: '副标题'.repeat(100) })), task, ['a', 'b'], { theme, zoom: .5 }).html);
    const long = JSON.parse(await page.evaluate(captionMetricsExpression) as string);
    expect(long[0].width).toBe(600);
  } finally { await context.close(); }
});

// The PDF must recover glyph coverage, not key out only exact matte pixels:
// antialiased edges must blend with artwork in every supported canvas theme.
for (const theme of ['dark', 'light', 'warm'] as const) test(`overlapping ${theme} captions composite as transparent glyphs over later board artwork`, async ({ browser }) => {
  const context = await browser.newContext({ deviceScaleFactor: 2 });
  const page = await context.newPage();
  const task = { name: 'Canvas', variants: [
    { id: 'v1', name: 'FIRST 🍒', artboards: [{ id: 'a', name: 'OVERLAP A 🍊' }] },
    { id: 'v2', name: 'SECOND', artboards: [{ id: 'b', name: 'LATER B' }] },
  ] } as TaskReadView;
  const docs = { a: { width: 390, height: 844, projectData: { dcCanvas: { x: 0, y: 100 } } }, b: { width: 390, height: 844, projectData: { dcCanvas: { x: 0, y: 0 } } } } as unknown as Record<string, ArtboardDocumentV1>;
  const sections = canonicalCanvasSections(task, docs, 1);
  const atlas = createCaptionAtlas(sections, task, ['a', 'b'], { theme, zoom: 1 });
  const decode = (stream: PDFRawStream) => decodePDFRawStream(stream).decode();
  const raster = async (png: Buffer) => {
    const doc = await PDFDocument.create(); const image = await doc.embedPng(png); await image.embed();
    return decode(rawImage(doc, image.ref));
  };
  try {
    await page.setViewportSize({ width: atlas.width, height: atlas.height });
    await page.setContent(atlas.html); await page.evaluate(() => document.fonts.ready);
    const regions = captionRegions(atlas, JSON.parse(await page.evaluate(captionMetricsExpression) as string));
    const png = await page.screenshot();
    // Independent browser reference: the same CSS text painted directly on blue artwork.
    await page.addStyleTag({ content: 'html,body{background:rgb(35,105,180)}' });
    const reference = await raster(await page.screenshot());
    const boards = sections.flatMap(section => section.boards), sources = [];
    for (const rectangle of boards) {
      await page.setViewportSize({ width: rectangle.width, height: rectangle.height });
      await page.setContent('<style>body{margin:0;background:rgb(35,105,180)}</style>');
      sources.push({ png: await page.screenshot(), rectangle, logicalSize: rectangle, pageSize: rectangle, captureScale: 2 as const });
    }
    const plan = planCanvasPdf(presentationBounds(boards, regions, 1));
    const bytes = await composeCanvasPdf(sources, plan, { atlas, png, regions });
    const directory = resolve('docs/superpowers/plans/2026-11-16-canvas-pdf-visual-fidelity');
    await writeFile(join(directory, `overlap-${theme}.pdf`), bytes);
    const pdf = await PDFDocument.load(bytes);
    const objects = pdf.getPage(0).node.Resources()!.lookup(PDFName.of('XObject'), PDFDict);
    const imageStreams = objects.values().map(ref => rawImage(pdf, ref));
    const caption = imageStreams.find(stream => stream.dict.get(PDFName.of('Width'))!.toString() === String(atlas.width * 2))!;
    const maskRef = caption.dict.get(PDFName.of('SMask'));
    expect(maskRef, 'opaque caption matte erases underlying artwork').toBeDefined();
    const mask = decode(rawImage(pdf, maskRef!)), pixels = decode(caption);
    let partial = 0, blank = 0, ink = 0, maximumError = 0;
    for (const slot of atlas.slots) for (let y = slot.y * 2; y < (slot.y + slot.height) * 2; y++) for (let x = 0; x < Math.ceil(slot.width * 2); x++) {
      const index = y * atlas.width * 2 + x, alpha = mask[index]! / 255;
      if (alpha === 0) blank++; else { ink++; if (alpha > .05 && alpha < .5) partial++; }
      for (let channel = 0; channel < 3; channel++) {
        const composited = Math.round(pixels[index * 3 + channel]! * alpha + [35, 105, 180][channel]! * (1 - alpha));
        maximumError = Math.max(maximumError, Math.abs(composited - reference[index * 3 + channel]!));
      }
    }
    expect(maximumError).toBeLessThanOrEqual(3);
    expect(blank).toBeGreaterThan(10000); expect(ink).toBeGreaterThan(500); expect(partial).toBeGreaterThan(100);
    for (const stream of imageStreams.filter(stream => stream !== caption)) {
      expect(stream.dict.get(PDFName.of('SMask'))).toBeUndefined();
      const original = decode(stream); expect([...original.slice(0, 3)]).toEqual([35, 105, 180]);
      expect(original.every((value, index) => value === [35, 105, 180][index % 3])).toBe(true);
    }
  } finally { await context.close(); }
});

test('PDF board captions stay above every body while section headings stay below them', async ({ browser }) => {
  const context = await browser.newContext({ deviceScaleFactor: 2 });
  const page = await context.newPage();
  const task = { name: 'Canvas', variants: [{ id: 'v', name: 'Variant', artboards: [{ id: 'a', name: 'A' }, { id: 'b', name: 'B' }] }] } as TaskReadView;
  const docs = { a: { width: 390, height: 844, projectData: { dcCanvas: { x: 0, y: 100 } } }, b: { width: 390, height: 844, projectData: { dcCanvas: { x: 0, y: 0 } } } } as unknown as Record<string, ArtboardDocumentV1>;
  const sections = canonicalCanvasSections(task, docs, 1), boards = sections.flatMap(section => section.boards);
  const atlas = createCaptionAtlas(sections, task, ['a', 'b'], { theme: 'dark', zoom: 1 });
  try {
    await page.setViewportSize({ width: atlas.width, height: atlas.height }); await page.setContent(atlas.html);
    const regions = captionRegions(atlas, JSON.parse(await page.evaluate(captionMetricsExpression) as string));
    const png = await page.screenshot();
    await page.setViewportSize({ width: 390, height: 844 }); await page.setContent('<style>body{background:blue}</style>');
    const boardPng = await page.screenshot();
    const pdf = await PDFDocument.load(await composeCanvasPdf(boards.map(rectangle => ({ png: boardPng, rectangle, logicalSize: rectangle, pageSize: rectangle, captureScale: 2 })), planCanvasPdf(presentationBounds(boards, regions, 1)), { atlas, png, regions }));
    const objects = pdf.getPage(0).node.Resources()!.lookup(PDFName.of('XObject'), PDFDict);
    const contents = pdf.getPage(0).node.Contents()!;
    const entries = contents instanceof PDFArray ? contents.asArray() : [contents];
    const operators = entries.map(ref => Buffer.from(decodePDFRawStream(rawImage(pdf, ref)).decode()).toString()).join('\n');
    const drawWidths = [...operators.matchAll(/\/(Image-[^ ]+) Do/g)].map(match => rawImage(pdf, objects.get(PDFName.of(match[1]!))).dict.get(PDFName.of('Width'))!.toString());
    // One section, both bodies, then both transparent board headers (z-index:2).
    expect(drawWidths).toEqual(['1200', '780', '780', '1200', '1200']);
  } finally { await context.close(); }
});
