import { chmod, mkdir, readFile, readdir, realpath, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { PDFArray, PDFDocument, PDFRawStream, decodePDFRawStream } from 'pdf-lib';
import { applyTransaction, importArtboardHtml, openProject } from '@designcanvas/core';
import { composeCanvasPdf, exportPdf, planCanvasPdf, planPdfCapture } from '../src/export/pdf.js';
import { exportPng } from '../src/export/png.js';
import type { ExportReport } from '../src/export/png.js';
import { exportCommands } from '../src/commands/export.js';
import { exportFixture } from './fixtures/export-artboards.js';
import { interceptPublisherBridge } from './fixtures/publisher-bridge.js';
import { BridgeError } from '../src/export/filesystem-bridge.js';

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); });
async function setup() {
  const f = await exportFixture();
  vi.stubEnv('DESIGNCANVAS_EXPORT_BACKEND', 'orca'); vi.stubEnv('ORCA_CLI_COMMAND', resolve('packages/cli/test/fixtures/fake-orca.mjs'));
  vi.stubEnv('FAKE_ORCA_LOG', join(f.root, 'capture.log')); vi.stubEnv('FAKE_ORCA_PROJECT', f.project); vi.stubEnv('FAKE_ORCA_MODE', 'export');
  return { ...f, context: openProject(f.project, { runtimeRoot: f.runtime }), outputDirectory: join(await realpath(f.root), 'out') };
}
const canvas = { pdfLayout: 'canvas', includeManifest: false } as const;
function content(doc: PDFDocument) {
  const streams = doc.getPage(0).node.Contents()!;
  return (streams instanceof PDFArray ? streams.asArray() : [streams]).map(entry => {
    const stream = doc.context.lookup(entry); if (!(stream instanceof PDFRawStream)) throw new Error('Expected stream');
    return Buffer.from(decodePDFRawStream(stream).decode()).toString();
  }).join('\n');
}
async function replace(f: Awaited<ReturnType<typeof setup>>, index: number, revision: number, width: number, height: number, x: number, y: number, missing = false) {
  const artboard = importArtboardHtml({ id: f.boards[index].id, name: `Board ${index}`, semanticSlot: `board-${index}`, width, height, html: missing ? `<img src='/assets/${'a'.repeat(64)}'>` : '<div>Canvas</div>' });
  artboard.projectData.dcCanvas = { x, y };
  await applyTransaction(f.context, { schemaVersion: 1, taskId: f.taskId, baseTaskRevision: revision, operations: [{ type: 'artboard.replace', artboard }] });
}
it('exports canonical draw order and negative mixed-size fractional positions onto one page without metadata', async () => {
  const f = await setup(); await replace(f, 0, 3, 199.5, 149.25, -50, -30); await replace(f, 1, 4, 100, 80, 20, 20);
  const report = await exportCommands['export pdf']!.execute(f.context, { schemaVersion: 1, taskId: f.taskId, scale: 1, outputDirectory: f.outputDirectory, artboardIds: [f.boards[1].id, f.boards[0].id], ...canvas }) as ExportReport;
  const doc = await PDFDocument.load(await readFile(join(f.outputDirectory, 'export.pdf')));
  expect(doc.getPageCount()).toBe(1); expect(doc.getPage(0).getSize()).toEqual({ width: 199.5, height: 149.25 });
  expect(report).toMatchObject({ taskRevision: 5, pageCount: 1, results: [{ artboardId: f.boards[1].id, artboardRevision: 2, ok: true }, { artboardId: f.boards[0].id, artboardRevision: 2, ok: true }] });
  expect(report).not.toHaveProperty('manifest'); expect(await readdir(f.outputDirectory)).toEqual(['export.pdf']);
  const operators = content(doc);
  expect(operators).toContain('0 0 199.5 149.25 re\nW\nn');
  expect(operators).toContain('1 0 0 1 0 -0.75 cm'); expect(operators).toContain('200 0 0 150 0 0 cm');
  expect(operators).toContain('70 19.25 100 80 re\nW\nn'); expect(operators).toContain('1 0 0 1 70 19.25 cm');
  expect(operators.indexOf('200 0 0 150 0 0 cm')).toBeLessThan(operators.indexOf('100 0 0 80 0 0 cm'));
});
it('uses the full canonical layout for subsets and preserves selected holes on preparation failure', async () => {
  const f = await setup(); await replace(f, 0, 3, 800, 600, -100, -50, true); await replace(f, 1, 4, 390, 844, 900, 100);
  const report = await exportPdf(f.context, { taskId: f.taskId, scale: 1, outputDirectory: f.outputDirectory, ...canvas });
  expect(report).toMatchObject({ pageCount: 1, results: [{ ok: false, artboardRevision: 2, error: { code: 'OBJECT_NOT_FOUND' } }, { ok: true }] });
  const doc = await PDFDocument.load(await readFile(join(f.outputDirectory, 'export.pdf')));
  expect(doc.getPage(0).getSize()).toEqual({ width: 1390, height: 994 }); expect(content(doc)).toContain('1000 0 390 844 re\nW\nn');
});
it('positions selected later variants from all frozen canonical documents at Studio zoom one', async () => {
  const f = await setup();
  const variant = (await f.cli(['variant', 'create'], { schemaVersion: 1, taskId: f.taskId, baseTaskRevision: 3 })).envelope.data;
  const created = (await f.cli(['artboard', 'create'], { schemaVersion: 1, taskId: f.taskId, baseTaskRevision: 4, variantId: variant.id, artboards: [{ name: 'Next', semanticSlot: 'next', width: 100, height: 50, html: '<div>Next</div>' }] })).envelope.data;
  const id = created.results[0].data.artboardId;
  const report = await exportPdf(f.context, { taskId: f.taskId, scale: 1, outputDirectory: f.outputDirectory, artboardIds: [id, f.boards[1].id], ...canvas });
  const doc = await PDFDocument.load(await readFile(join(f.outputDirectory, 'export.pdf')));
  expect(doc.getPage(0).getSize()).toEqual({ width: 1238, height: 1069 });
  const operators = content(doc); expect(operators).toContain('848 225 390 844 re\nW\nn'); expect(operators).toContain('0 0 100 50 re\nW\nn');
  expect(report.results.map(row => row.artboardId)).toEqual([id, f.boards[1].id]);
});
it('uniformly caps the entire canvas without scaling boards independently', async () => {
  const f = await setup(); await replace(f, 0, 3, 400, 300, -100, -20); await replace(f, 1, 4, 400, 300, 19400, 280);
  const report = await exportPdf(f.context, { taskId: f.taskId, scale: 1, outputDirectory: f.outputDirectory, ...canvas });
  const doc = await PDFDocument.load(await readFile(join(f.outputDirectory, 'export.pdf')));
  expect(doc.getPage(0).getSize()).toEqual({ width: 14400, height: 600 * (14400 / 19900) });
  expect(report).toMatchObject({ pageCount: 1 });
  const operators = content(doc); expect(operators).toContain(`${400 * (14400 / 19900)} 0 0 ${300 * (14400 / 19900)} 0 0 cm`);
});
it.each([
  [{ x: 0, y: 0, width: 1, height: 1 }, { x: Number.MAX_SAFE_INTEGER - 1, y: 0, width: 0.01, height: 1 }],
  [{ x: 0, y: 0, width: 1e6, height: Number.MIN_VALUE }],
].map(rectangles => ({ rectangles })))('rejects canvas geometry whose logical edge or scaled page cannot be represented', ({ rectangles }) => {
  expect(() => planCanvasPdf(rectangles)).toThrowError(expect.objectContaining({ code: 'INVALID_DIMENSIONS' }));
});
it('keeps a roundoff-sensitive canvas within the page cap and preserves embedded pixels', async () => {
  const rectangle = { x: -100, y: -30, width: 16653, height: 100 };
  const planned = planCanvasPdf([rectangle]);
  const doc = await PDFDocument.load(await composeCanvasPdf([{ png: await readFile(resolve('packages/cli/test/fixtures/screenshot-400x300.png')), logicalSize: rectangle, pageSize: planned.pageSize, captureScale: planPdfCapture(rectangle).captureScale, rectangle }], planned));
  expect(doc.getPageCount()).toBe(1); expect(doc.getPage(0).getWidth()).toBe(14400); expect(doc.getPage(0).getHeight()).toBeCloseTo(86.47090614303729, 10);
});
it.each([
  { name: 'positive subnormal page/clip dimension', rectangles: [{ x: 0, y: 0, width: 1, height: 1e-310 }] },
  { name: 'positive subnormal normalized clip/transform coordinate', rectangles: [{ x: 0, y: 0, width: 1, height: 1 }, { x: 1e-310, y: 0, width: 1, height: 1 }] },
])('rejects $name instead of composing malformed PDF numeric tokens', async ({ rectangles }) => {
  await expect((async () => {
    const plan = planCanvasPdf(rectangles), png = await readFile(resolve('packages/cli/test/fixtures/screenshot-400x300.png'));
    return composeCanvasPdf(rectangles.map(rectangle => ({ png, logicalSize: rectangle, rectangle, pageSize: plan.pageSize, captureScale: 2 })), plan);
  })()).rejects.toMatchObject({ code: 'INVALID_DIMENSIONS' });
});
it.each([0.125, 1e-7, 1e-300, 1e-309])('preserves valid subpixel PDF dimensions and coordinates at %s', async tiny => {
  const rectangles = [{ x: 0, y: 0, width: 1, height: tiny }, { x: tiny, y: 0, width: 1, height: tiny }];
  const plan = planCanvasPdf(rectangles), png = await readFile(resolve('packages/cli/test/fixtures/screenshot-400x300.png'));
  const doc = await PDFDocument.load(await composeCanvasPdf(rectangles.map(rectangle => ({ png, logicalSize: rectangle, rectangle, pageSize: plan.pageSize, captureScale: 2 })), plan));
  expect(doc.getPageCount()).toBe(1); expect(doc.getPage(0).getHeight()).toBe(tiny);
  const operators = content(doc); expect(operators).not.toMatch(/NaN|Infinity|finity/);
  const clips = [...operators.matchAll(/([^\n]+) re\nW\nn/g)].map(match => match[1]!.split(' ').map(Number));
  expect(clips).toEqual([[0, 0, 1, tiny], [tiny, 0, 1, tiny]]);
});
it('reports zero pages and publishes no artifact or JSON when all captures fail', async () => {
  const f = await setup(); vi.stubEnv('FAKE_ORCA_MODE', 'export-timeout');
  const report = await exportPdf(f.context, { taskId: f.taskId, scale: 1, outputDirectory: f.outputDirectory, ...canvas });
  expect(report).toMatchObject({ pageCount: 0, results: [{ ok: false }, { ok: false }] });
  expect(report).not.toHaveProperty('manifest'); expect(await readdir(f.outputDirectory)).toEqual([]);
});
it.each(['png', 'pdf'] as const)('artifact-only %s ignores unrelated sidecars through collisions, Unicode Save As and Replace', async format => {
  const f = await setup(); await mkdir(f.outputDirectory);
  await writeFile(join(f.outputDirectory, 'manifest.json'), 'unrelated'); await mkdir(join(f.outputDirectory, `审阅.${format}.manifest.json`));
  const run = format === 'pdf' ? exportPdf : exportPng;
  const input = { taskId: f.taskId, scale: 1 as const, outputDirectory: f.outputDirectory, exportName: '审阅', includeManifest: false };
  const first = await run(f.context, input); expect(first.results.every(row => row.ok)).toBe(true); expect(first).not.toHaveProperty('manifest');
  const before = await Promise.all(first.results.map(row => readFile(row.destination)));
  const collision = await run(f.context, input); expect(collision.results.every(row => row.error?.code === 'DESTINATION_EXISTS')).toBe(true);
  expect(await Promise.all(first.results.map(row => readFile(row.destination)))).toEqual(before);
  const replaced = await run(f.context, { ...input, overwrite: true }); expect(replaced.results.every(row => row.ok)).toBe(true); expect(replaced).not.toHaveProperty('manifest');
  expect(await readFile(join(f.outputDirectory, 'manifest.json'), 'utf8')).toBe('unrelated');
  expect((await readdir(f.outputDirectory)).sort()).toEqual([...new Set(first.results.map(row => row.destination.split('/').at(-1)!)), 'manifest.json', `审阅.${format}.manifest.json`].sort());
});
it('artifact-only replacement retains cleanup uncertainty and recovery paths', async () => {
  const f = await setup(); const input = { taskId: f.taskId, scale: 1 as const, outputDirectory: f.outputDirectory, ...canvas };
  await exportPdf(f.context, input);
  interceptPublisherBridge(async (op, forward) => { if (op.op === 'unlink' && String(op.name).startsWith('payload-')) throw new BridgeError(13); return forward(); });
  const report = await exportPdf(f.context, { ...input, overwrite: true });
  expect(report).toMatchObject({ pageCount: 1, cleanupError: { code: 'CLEANUP_FAILED' }, rolledBack: false, results: [{ ok: true }, { ok: true }] });
  expect(report.affectedDestinations).toHaveLength(1); expect(report).not.toHaveProperty('manifest');
});
it('artifact-only integrity failure rolls back the artifact without touching unrelated metadata', async () => {
  const f = await setup(); await mkdir(f.outputDirectory); await writeFile(join(f.outputDirectory, 'manifest.json'), 'keep');
  interceptPublisherBridge(async (op, forward) => { if (op.op === 'link' && op.destination === 'export.pdf') { const result = await forward(); await chmod(f.outputDirectory, 0o777); return result; } return forward(); });
  await expect(exportPdf(f.context, { taskId: f.taskId, scale: 1, outputDirectory: f.outputDirectory, ...canvas })).rejects.toMatchObject({ details: { rolledBack: true } });
  expect(await readdir(f.outputDirectory)).toEqual(['manifest.json']); expect(await readFile(join(f.outputDirectory, 'manifest.json'), 'utf8')).toBe('keep');
});
it.each([['pdf', { pdfLayout: 'other' }], ['pdf', { includeManifest: 'no' }], ['png', { pdfLayout: 'canvas' }]] as const)('rejects invalid %s options before preparation, capture or directory creation', async (format, options) => {
  const f = await setup();
  await expect(exportCommands[`export ${format}`]!.execute(f.context, { schemaVersion: 1, taskId: f.taskId, outputDirectory: f.outputDirectory, ...options })).rejects.toMatchObject({ code: 'INVALID_INPUT' });
  await expect(readdir(f.outputDirectory)).rejects.toMatchObject({ code: 'ENOENT' }); await expect(readFile(join(f.root, 'capture.log'))).rejects.toMatchObject({ code: 'ENOENT' });
});

it('frames a Studio canvas with theme, inverse-zoom headings and one shared caption atlas', async () => {
  const f = await setup();
  const report = await exportPdf(f.context, { taskId: f.taskId, scale: 1, outputDirectory: f.outputDirectory, ...canvas, canvasPresentation: { theme: 'dark', zoom: .5 } });
  expect(report).toMatchObject({ pageCount: 1, results: [{ ok: true }, { ok: true }] });
  const doc = await PDFDocument.load(await readFile(join(f.outputDirectory, 'export.pdf')));
  expect(doc.getPage(0).getSize()).toEqual({ width: 1366, height: 1162 });
  expect(content(doc)).toContain('0.09019607843137255 0.09019607843137255 0.09019607843137255 rg');
  const log = (await readFile(join(f.root, 'capture.log'), 'utf8')).trim().split('\n').map(line => JSON.parse(line) as string[]);
  expect(log.filter(args => args[0] === 'full-screenshot' && !args.includes('--help'))).toHaveLength(6);
  expect(log.filter(args => args[0] === 'tab' && args[1] === 'create')).toHaveLength(1);
  expect(await readdir(f.outputDirectory)).toEqual(['export.pdf']);
});
it.each([null, { theme: 'blue', zoom: 1 }, { theme: 'dark', zoom: 0 }, { theme: 'light', zoom: 8.01 }, { theme: 'warm', zoom: NaN }])('rejects invalid presentation %j before any output', async canvasPresentation => {
  const f = await setup();
  await expect(exportCommands['export pdf']!.execute(f.context, { schemaVersion: 1, taskId: f.taskId, outputDirectory: f.outputDirectory, ...canvas, canvasPresentation })).rejects.toMatchObject({ code: 'INVALID_INPUT' });
  await expect(readdir(f.outputDirectory)).rejects.toMatchObject({ code: 'ENOENT' });
});
it.each(['export-caption-fail', 'export-caption-invalid'])('fails the styled PDF honestly when %s and protects the prior artifact', async mode => {
  const f = await setup(); await mkdir(f.outputDirectory); await writeFile(join(f.outputDirectory, 'export.pdf'), 'owned prior PDF');
  vi.stubEnv('FAKE_ORCA_MODE', mode);
  const report = await exportPdf(f.context, { taskId: f.taskId, scale: 1, outputDirectory: f.outputDirectory, overwrite: true, ...canvas, canvasPresentation: { theme: 'light', zoom: .5 } });
  expect(report.pageCount).toBe(0); expect(report.results.every(row => !row.ok && row.error)).toBe(true);
  expect(await readFile(join(f.outputDirectory, 'export.pdf'), 'utf8')).toBe('owned prior PDF'); expect(await readdir(f.outputDirectory)).toEqual(['export.pdf']);
});
it('skips every caption and board capture on a styled PDF collision', async () => {
  const f = await setup(); await mkdir(f.outputDirectory); await writeFile(join(f.outputDirectory, 'export.pdf'), 'owned prior PDF');
  const report = await exportPdf(f.context, { taskId: f.taskId, scale: 1, outputDirectory: f.outputDirectory, ...canvas, canvasPresentation: { theme: 'warm', zoom: .482260711 } });
  expect(report.results.every(row => row.error?.code === 'DESTINATION_EXISTS')).toBe(true); expect(report.pageCount).toBe(0);
  await expect(readFile(join(f.root, 'capture.log'))).rejects.toMatchObject({ code: 'ENOENT' });
});
it('reserves failed-board geometry with presentation but omits its board caption and image', async () => {
  const f = await setup(); await replace(f, 0, 3, 800, 600, -100, -50, true); await replace(f, 1, 4, 390, 844, 900, 100);
  const report = await exportPdf(f.context, { taskId: f.taskId, scale: 1, outputDirectory: f.outputDirectory, ...canvas, canvasPresentation: { theme: 'light', zoom: .5 } });
  expect(report).toMatchObject({ pageCount: 1, results: [{ ok: false }, { ok: true }] });
  const doc = await PDFDocument.load(await readFile(join(f.outputDirectory, 'export.pdf')));
  expect(doc.getPage(0).getSize()).toEqual({ width: 1518, height: 1312 });
  expect([...content(doc).matchAll(/ Do\n/g)]).toHaveLength(3); // section, successful label, successful board
});
