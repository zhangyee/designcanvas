import { chmod, readFile, readdir, writeFile, mkdir, realpath } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { PDFDocument, PDFDict, PDFName, PDFNumber, PDFRawStream, PDFArray, decodePDFRawStream } from 'pdf-lib';
import { openProject } from '@designcanvas/core';
import { composePdf, exportPdf, planPdfCapture } from '../src/export/pdf.js';
import { captureArtboard } from '../src/export/orca-capture.js';
import { exportFixture } from './fixtures/export-artboards.js';
import { interceptPublisherBridge } from './fixtures/publisher-bridge.js';
import { BridgeError } from '../src/export/filesystem-bridge.js';

const image = () => readFile(resolve('packages/cli/test/fixtures/screenshot-400x300.png'));
afterEach(() => { vi.unstubAllEnvs(); vi.restoreAllMocks(); });
function raw(doc: PDFDocument, value: Parameters<PDFDocument['context']['lookup']>[0]) {
  const stream = doc.context.lookup(value); if (!(stream instanceof PDFRawStream)) throw new Error('Expected a PDF stream'); return stream;
}
function images(doc: PDFDocument, index: number) {
  const resources = doc.getPage(index).node.Resources()!;
  const objects = resources.lookup(PDFName.of('XObject'), PDFDict);
  return objects.values().map(value => raw(doc, value));
}
function content(doc: PDFDocument, index: number) {
  const streams = doc.getPage(index).node.Contents()!;
  const entries = streams instanceof PDFArray ? streams.asArray() : [streams];
  return entries.map(entry => Buffer.from(decodePDFRawStream(raw(doc, entry)).decode()).toString()).join('\n');
}
it('writes mixed logical page sizes with the original raster pixels and no font resources', async () => {
  const png = await image();
  const doc = await PDFDocument.load(await composePdf([
    { png, logicalSize: { width: 200, height: 150 }, pageSize: { width: 200, height: 150 }, captureScale: 2 },
    { png, logicalSize: { width: 20000, height: 15000 }, pageSize: { width: 14400, height: 10800 } },
  ]));
  expect(doc.getPageCount()).toBe(2);
  expect(doc.getPages().map(page => page.getSize())).toEqual([{ width: 200, height: 150 }, { width: 14400, height: 10800 }]);
  for (const index of [0, 1]) {
    const raster = images(doc, index)[0]!;
    expect(raster.dict.lookup(PDFName.of('Width'), PDFNumber).asNumber()).toBe(400);
    expect(raster.dict.lookup(PDFName.of('Height'), PDFNumber).asNumber()).toBe(300);
    expect(doc.getPage(index).node.Resources()!.lookup(PDFName.of('Font'), PDFDict).keys().length).toBe(0);
  }
});
it('clips padded fractional captures at the top-left without shrinking the raster to fill the page', async () => {
  const doc = await PDFDocument.load(await composePdf([{ png: await image(), logicalSize: { width: 199.5, height: 149.25 }, pageSize: { width: 199.5, height: 149.25 }, captureScale: 2 }]));
  expect(doc.getPage(0).getSize()).toEqual({ width: 199.5, height: 149.25 });
  const operators = content(doc, 0);
  expect(operators).toContain('0 0 199.5 149.25 re\nW\nn');
  expect(operators).toContain('1 0 0 1 0 -0.75 cm');
  expect(operators).toContain('200 0 0 150 0 0 cm');
});
it.each([
  [400.5, 300.25, 2, 401, 301, 802, 602, 400.5, 300.25],
  [8000, 8000, 1, 8000, 8000, 8000, 8000, 8000, 8000],
  [32000, 32000, 0.25, 32000, 32000, 8000, 8000, 14400, 14400],
] as const)('plans %sx%s using the highest scale within the actual pixel budget', (width, height, scale, vw, vh, pw, ph, pageW, pageH) => {
  expect(planPdfCapture({ width, height })).toEqual({ captureScale: scale, viewport: { width: vw, height: vh }, pixelSize: { width: pw, height: ph }, pageSize: { width: pageW, height: pageH } });
});
it('budgets padded pixels and proportionally caps fractional pages at 14400 points', () => {
  expect(planPdfCapture({ width: 16000.5, height: 15999.25 })).toEqual({ captureScale: 0.25, viewport: { width: 16004, height: 16000 }, pixelSize: { width: 4001, height: 4000 }, pageSize: { width: 14400, height: 14398.875035155152 } });
  expect(planPdfCapture({ width: 16000, height: 16000 })).toMatchObject({ captureScale: 0.5, pixelSize: { width: 8000, height: 8000 } });
  expect(() => planPdfCapture({ width: 32001, height: 32001 })).toThrowError(expect.objectContaining({ code: 'EXPORT_TOO_LARGE' }));
  expect(() => planPdfCapture({ width: 1e308, height: 100 })).toThrowError(expect.objectContaining({ code: 'INVALID_DIMENSIONS' }));
});
async function setup() {
  const f = await exportFixture();
  vi.stubEnv('DESIGNCANVAS_EXPORT_BACKEND', 'orca'); vi.stubEnv('ORCA_CLI_COMMAND', resolve('packages/cli/test/fixtures/fake-orca.mjs')); vi.stubEnv('FAKE_ORCA_LOG', join(f.root, 'orca')); vi.stubEnv('FAKE_ORCA_PROJECT', f.project); vi.stubEnv('FAKE_ORCA_MODE', 'export');
  return { ...f, context: openProject(f.project, { runtimeRoot: f.runtime }), outputDirectory: join(await realpath(f.root), 'pdf') };
}
it.each([0.5, 0.25] as const)('captures at %sx with exact integral pixels', async scale => {
  const f = await setup();
  const png = await captureArtboard({ pageId: 'export-page', worktree: f.project, pageUrl: 'http://127.0.0.1:1/e/secret/a', width: 400, height: 300, scale });
  expect([png.readUInt32BE(16), png.readUInt32BE(20)]).toEqual(scale === 0.5 ? [200, 150] : [100, 75]);
});
it('exports fractional logical sizes through Orca while retaining original geometry and revisions', async () => {
  const f = await setup();
  await f.cli(['artboard', 'replace'], { schemaVersion: 1, taskId: f.taskId, baseTaskRevision: 3, artboard: { id: f.boards[0].id, name: 'Fractional', semanticSlot: 'desktop', width: 400.5, height: 300.25, html: '<div>Fractional</div>' } });
  const report = await exportPdf(f.context, { taskId: f.taskId, outputDirectory: f.outputDirectory, scale: 1, artboardIds: [f.boards[1].id, f.boards[0].id] });
  expect(report).toMatchObject({ format: 'pdf', scale: 2, taskRevision: 4, rolledBack: false, results: [{ artboardId: f.boards[1].id, ok: true, captureScale: 2 }, { artboardId: f.boards[0].id, artboardRevision: 2, ok: true, captureScale: 2, logicalSize: { width: 400.5, height: 300.25 }, pixelSize: { width: 802, height: 602 }, pageSize: { width: 400.5, height: 300.25 } }] });
  const doc = await PDFDocument.load(await readFile(join(f.outputDirectory, 'export.pdf')));
  expect(doc.getPages().map(page => page.getSize())).toEqual([{ width: 390, height: 844 }, { width: 400.5, height: 300.25 }]);
  expect(JSON.parse(await readFile(report.manifest, 'utf8'))).toEqual(report);
  const calls = (await readFile(join(f.root, 'orca'), 'utf8')).trim().split('\n').map(line => JSON.parse(line) as string[]);
  expect(calls.filter(args => args[0] === 'viewport' && !args.includes('--help')).map(args => [args[args.indexOf('--width') + 1], args[args.indexOf('--height') + 1]])).toEqual([['390', '844'], ['390', '844'], ['401', '301'], ['401', '301']]);
  expect(calls.filter(args => args[0] === 'tab' && args[1] === 'close' && !args.includes('--help'))).toHaveLength(1);
});
it('demotes every captured PDF board on a publish collision and preserves preparation errors', async () => {
  const f = await setup();
  const variant = (await f.cli(['variant', 'create'], { schemaVersion: 1, taskId: f.taskId, baseTaskRevision: 3 })).envelope.data;
  const created = await f.cli(['artboard', 'create'], { schemaVersion: 1, taskId: f.taskId, baseTaskRevision: 4, variantId: variant.id, artboards: [{ name: 'Missing', semanticSlot: 'bad', width: 10, height: 10, html: `<img src='/assets/${'a'.repeat(64)}'>` }] });
  const bad = created.envelope.data.results[0].data.artboardId;
  await mkdir(f.outputDirectory); await writeFile(join(f.outputDirectory, 'export.pdf'), 'existing user file');
  const report = await exportPdf(f.context, { taskId: f.taskId, outputDirectory: f.outputDirectory, scale: 1, artboardIds: [f.boards[0].id, bad, f.boards[1].id] });
  expect(report.results).toMatchObject([{ ok: false, error: { code: 'DESTINATION_EXISTS' } }, { ok: false, error: { code: 'OBJECT_NOT_FOUND' } }, { ok: false, error: { code: 'DESTINATION_EXISTS' } }]);
  expect(await readFile(join(f.outputDirectory, 'export.pdf'), 'utf8')).toBe('existing user file');
  expect(JSON.parse(await readFile(report.manifest, 'utf8')).results).toEqual(report.results);
});
it('keeps a successful PDF when the manifest has an ordinary publication collision', async () => {
  const f = await setup(); await mkdir(f.outputDirectory); await writeFile(join(f.outputDirectory, 'manifest.json'), 'user manifest');
  const report = await exportPdf(f.context, { taskId: f.taskId, outputDirectory: f.outputDirectory, scale: 3 });
  expect(report).toMatchObject({ manifestError: { code: 'MANIFEST_WRITE_FAILED' }, results: [{ ok: true }, { ok: true }] });
  expect((await PDFDocument.load(await readFile(join(f.outputDirectory, 'export.pdf')))).getPageCount()).toBe(2);
  expect(await readFile(join(f.outputDirectory, 'manifest.json'), 'utf8')).toBe('user manifest');
  expect((await readdir(f.outputDirectory)).sort()).toEqual(['export.pdf', 'manifest.json']);
});

it('isolates a preparation failure and puts only successful selected artboards into the PDF in order', async () => {
  const f = await setup();
  const variant = (await f.cli(['variant', 'create'], { schemaVersion: 1, taskId: f.taskId, baseTaskRevision: 3 })).envelope.data;
  const created = await f.cli(['artboard', 'create'], { schemaVersion: 1, taskId: f.taskId, baseTaskRevision: 4, variantId: variant.id, artboards: [{ name: 'Missing', semanticSlot: 'bad', width: 10, height: 10, html: `<img src='/assets/${'a'.repeat(64)}'>` }] });
  const bad = created.envelope.data.results[0].data.artboardId;
  const report = await exportPdf(f.context, { taskId: f.taskId, outputDirectory: f.outputDirectory, scale: 1, artboardIds: [f.boards[1].id, bad, f.boards[0].id] });
  expect(report.results).toMatchObject([{ artboardId: f.boards[1].id, ok: true }, { artboardId: bad, ok: false, error: { code: 'OBJECT_NOT_FOUND' } }, { artboardId: f.boards[0].id, ok: true }]);
  const doc = await PDFDocument.load(await readFile(join(f.outputDirectory, 'export.pdf')));
  expect(doc.getPages().map(page => page.getSize())).toEqual([{ width: 390, height: 844 }, { width: 800, height: 600 }]);
});
it('writes an honest failure manifest without an empty PDF after every capture times out', async () => {
  const f = await setup(); vi.stubEnv('FAKE_ORCA_MODE', 'export-timeout');
  const report = await exportPdf(f.context, { taskId: f.taskId, outputDirectory: f.outputDirectory, scale: 1 });
  expect(report.results).toMatchObject([{ ok: false, error: { code: 'EXPORT_TIMEOUT' } }, { ok: false, error: { code: 'EXPORT_TIMEOUT' } }]);
  expect(await readdir(f.outputDirectory)).toEqual(['manifest.json']);
  expect(JSON.parse(await readFile(report.manifest, 'utf8'))).toEqual(report);
});
it.each([false, true])('reports PDF integrity rollback (unlink blocked: %s) without erasing preparation errors', async blockUnlink => {
  const f = await setup();
  const variant = (await f.cli(['variant', 'create'], { schemaVersion: 1, taskId: f.taskId, baseTaskRevision: 3 })).envelope.data;
  const created = await f.cli(['artboard', 'create'], { schemaVersion: 1, taskId: f.taskId, baseTaskRevision: 4, variantId: variant.id, artboards: [{ name: 'Missing', semanticSlot: 'bad', width: 10, height: 10, html: `<img src='/assets/${'a'.repeat(64)}'>` }] });
  const bad = created.envelope.data.results[0].data.artboardId;
  interceptPublisherBridge(async (op, forward) => {
    if (op.op === 'link' && op.destination === 'export.pdf') { const result = await forward(); await chmod(f.outputDirectory, 0o777); return result; }
    if (blockUnlink && op.op === 'unlink' && op.name === 'export.pdf') throw new BridgeError(13);
    return forward();
  });
  const code = blockUnlink ? 'ROLLBACK_FAILED' : 'UNSAFE_PATH';
  await expect(exportPdf(f.context, { taskId: f.taskId, outputDirectory: f.outputDirectory, scale: 2, artboardIds: [f.boards[0].id, bad, f.boards[1].id] })).rejects.toMatchObject({ code, details: { format: 'pdf', rolledBack: !blockUnlink, affectedDestinations: blockUnlink ? [join(f.outputDirectory, 'export.pdf')] : [], results: [{ ok: false, error: { code } }, { ok: false, error: { code: 'OBJECT_NOT_FOUND' } }, { ok: false, error: { code } }] } });
  expect(await readdir(f.outputDirectory)).toEqual(blockUnlink ? ['export.pdf'] : []);
});

it.each([
  [{ width: 16653, height: 100 }, { width: 14400, height: 86.47090614303729 }],
  [{ width: 100, height: 16653 }, { width: 86.47090614303729, height: 14400 }],
])('composes the planner page for a roundoff-sensitive logical size %j within the strict PDF cap', async (logicalSize, expectedSize) => {
  const planned = planPdfCapture(logicalSize);
  // Pass the planner result to the real composer before checking its geometry:
  // this regression must exercise the former rejection, not just arithmetic.
  const doc = await PDFDocument.load(await composePdf([{ png: await image(), logicalSize, pageSize: planned.pageSize }]));
  const actual = doc.getPage(0).getSize();
  for (const size of [planned.pageSize, actual]) {
    expect(size.width).toBeLessThanOrEqual(14400); expect(size.height).toBeLessThanOrEqual(14400);
    expect(size.width).toBeCloseTo(expectedSize.width, 10); expect(size.height).toBeCloseTo(expectedSize.height, 10);
    expect(size.width / size.height).toBeCloseTo(logicalSize.width / logicalSize.height, 12);
  }
});
it('retains every successful mixed PDF board when a capped page is sensitive to floating-point roundoff', async () => {
  const f = await setup();
  await f.cli(['artboard', 'replace'], { schemaVersion: 1, taskId: f.taskId, baseTaskRevision: 3, artboard: { id: f.boards[0].id, name: 'Wide', semanticSlot: 'desktop', width: 16653, height: 100, html: '<div>Wide</div>' } });
  const report = await exportPdf(f.context, { taskId: f.taskId, outputDirectory: f.outputDirectory, scale: 1, artboardIds: [f.boards[1].id, f.boards[0].id] });
  expect(report.results).toMatchObject([{ artboardId: f.boards[1].id, ok: true }, { artboardId: f.boards[0].id, ok: true, captureScale: 2, logicalSize: { width: 16653, height: 100 }, pixelSize: { width: 33306, height: 200 }, pageSize: { width: 14400 } }]);
  const doc = await PDFDocument.load(await readFile(join(f.outputDirectory, 'export.pdf')));
  expect(doc.getPageCount()).toBe(2); expect(doc.getPage(0).getSize()).toEqual({ width: 390, height: 844 });
  const capped = doc.getPage(1).getSize();
  expect(capped.width).toBe(14400); expect(capped.height).toBeCloseTo(86.47090614303729, 10);
  expect(capped).toEqual(report.results[1]!.pageSize);
  expect(capped.width / capped.height).toBeCloseTo(166.53, 12);
  expect(JSON.parse(await readFile(report.manifest, 'utf8')).results).toEqual(report.results);
});

it('preflights an existing PDF before any Orca call and reports resolved collisions', async () => {
 const f = await setup(); await mkdir(f.outputDirectory); await writeFile(join(f.outputDirectory, 'export.pdf'), 'old');
 const report = await exportPdf(f.context, { taskId: f.taskId, outputDirectory: f.outputDirectory, scale: 1 });
 expect(report.conflicts).toEqual(['export.pdf']);
 await expect(readFile(join(f.root, 'orca'))).rejects.toMatchObject({ code: 'ENOENT' });
});
it('Save As names both PDF and metadata and keeps the default pair intact', async () => {
 const f = await setup(); await mkdir(f.outputDirectory); await writeFile(join(f.outputDirectory, 'export.pdf'), 'old'); await writeFile(join(f.outputDirectory, 'manifest.json'), 'old metadata');
 const report = await exportPdf(f.context, { taskId: f.taskId, outputDirectory: f.outputDirectory, scale: 1, exportName: 'Review' });
 expect(report.manifest).toBe(join(f.outputDirectory, 'Review.pdf.manifest.json')); expect(report.results.every(row => row.destination === join(f.outputDirectory, 'Review.pdf') && row.ok)).toBe(true);
 expect(await readFile(join(f.outputDirectory, 'export.pdf'), 'utf8')).toBe('old'); expect(JSON.parse(await readFile(report.manifest, 'utf8'))).toEqual(report);
});
