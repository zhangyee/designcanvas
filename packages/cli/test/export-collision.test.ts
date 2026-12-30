import { mkdir, readFile, readdir, realpath, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { openProject } from '@designcanvas/core';
import { exportPdf } from '../src/export/pdf.js';
import { exportPng } from '../src/export/png.js';
import { exportFixture } from './fixtures/export-artboards.js';
import { interceptPublisherBridge } from './fixtures/publisher-bridge.js';
import { BridgeError } from '../src/export/filesystem-bridge.js';
import { exportNames } from '../src/export/naming.js';
vi.setConfig({ testTimeout: process.env.CI ? 90_000 : 30_000 });
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); });
async function setup() {
 const f = await exportFixture(); vi.stubEnv('DESIGNCANVAS_EXPORT_BACKEND', 'orca'); vi.stubEnv('ORCA_CLI_COMMAND', resolve('packages/cli/test/fixtures/fake-orca.mjs')); vi.stubEnv('FAKE_ORCA_LOG', join(f.root, 'capture.log')); vi.stubEnv('FAKE_ORCA_PROJECT', f.project); vi.stubEnv('FAKE_ORCA_MODE', 'export');
 const outputDirectory = join(await realpath(f.root), 'out'); const context = openProject(f.project, { runtimeRoot: f.runtime });
 const input = { taskId: f.taskId, outputDirectory, scale: 1 as const };
 return { ...f, outputDirectory, context, input };
}
it.each(['', ' ', '.', '..', ' a', 'a ', 'a/b', 'a\\b', 'a\0b', 'a\nb', 'é'.repeat(101)])('rejects invalid export stem %j before preparation', async exportName => {
 expect(() => exportNames('pdf', { exportName })).toThrowError(expect.objectContaining({ code: 'INVALID_INPUT' }));
});
it('resolves the reserved PDF alias and independent format-qualified custom sidecars', () => {
 expect(exportNames('pdf', { exportName: 'ExPoRt' })).toMatchObject({ manifest: 'manifest.json' }); expect(exportNames('pdf', { exportName: 'ExPoRt' }).artifact('')).toBe('export.pdf');
 expect(exportNames('pdf', { exportName: 'Review' }).manifest).toBe('Review.pdf.manifest.json'); expect(exportNames('png', { exportName: 'Review' }).manifest).toBe('Review.png.manifest.json');
});
it('replaces the legacy PDF pair through the explicit case-insensitive alias', async () => {
 const f = await setup(); const old = await exportPdf(f.context, f.input);
 await f.cli(['artboard', 'replace'], { schemaVersion: 1, taskId: f.taskId, baseTaskRevision: 3, artboard: { id: f.boards[0].id, name: 'Updated', semanticSlot: 'desktop', width: 400, height: 300, html: '<div>Changed</div>' } });
 const report = await exportPdf(f.context, { ...f.input, exportName: 'EXPORT', overwrite: true });
 expect(report).toMatchObject({ taskRevision: 4, results: [{ ok: true }, { ok: true }] }); expect(report.manifest).toBe(old.manifest);
 expect(JSON.parse(await readFile(report.manifest, 'utf8'))).toEqual(report); expect((await readdir(f.outputDirectory)).sort()).toEqual(['export.pdf', 'manifest.json']);
});
it('restores a named PDF pair when sidecar publication fails', async () => {
 const f = await setup(); const input = { ...f.input, exportName: 'Review' }; const old = await exportPdf(f.context, input);
 const pdf = await readFile(old.results[0]!.destination), metadata = await readFile(old.manifest);
 interceptPublisherBridge(async (op, forward) => { if (op.op === 'swap' && op.destination === 'Review.pdf.manifest.json') throw new BridgeError(13); return forward(); });
 await expect(exportPdf(f.context, { ...input, overwrite: true })).rejects.toMatchObject({ details: { rolledBack: true, results: [{ ok: false }, { ok: false }] } });
 expect(await readFile(old.results[0]!.destination)).toEqual(pdf); expect(await readFile(old.manifest)).toEqual(metadata); expect((await readdir(f.outputDirectory)).sort()).toEqual(['Review.pdf', 'Review.pdf.manifest.json']);
});
it.each(['unrelated', 'wrong-path', 'oversized'])('rejects %s existing metadata before any capture or artifact swap', async kind => {
 const f = await setup(); const report = await exportPdf(f.context, f.input); const pdf = await readFile(report.results[0]!.destination);
 const bad = kind === 'unrelated' ? '{}' : kind === 'oversized' ? ' '.repeat(1024 * 1024 + 1) : JSON.stringify({ ...report, results: report.results.map(row => ({ ...row, destination: join(f.root, 'unrelated.pdf') })) });
 await writeFile(report.manifest, bad); await writeFile(join(f.root, 'capture.log'), '');
 await expect(exportPdf(f.context, { ...f.input, overwrite: true })).rejects.toMatchObject({ code: 'EXPORT_METADATA_CONFLICT' });
 expect(await readFile(join(f.root, 'capture.log'), 'utf8')).toBe(''); expect(await readFile(report.manifest, 'utf8')).toBe(bad); expect(await readFile(report.results[0]!.destination)).toEqual(pdf);
});
it.each(['pdf', 'png'] as const)('keeps the old %s bundle when every capture fails', async format => {
 const f = await setup(); const run = format === 'pdf' ? exportPdf : exportPng; const old = await run(f.context, f.input); const paths = [...new Set(old.results.map(row => row.destination)), old.manifest]; const before = await Promise.all(paths.map(path => readFile(path)));
 vi.stubEnv('FAKE_ORCA_MODE', 'export-timeout'); const report = await run(f.context, { ...f.input, overwrite: true });
 expect(report.results.every(row => !row.ok)).toBe(true); expect(report.manifestError?.code).toBe('MANIFEST_RETAINED'); expect(await Promise.all(paths.map(path => readFile(path)))).toEqual(before);
});
it('keeps the existing PDF and metadata when just one artboard cannot be exported', async () => {
 const f = await setup(); const old = await exportPdf(f.context, f.input);
 const paths = [old.results[0]!.destination, old.manifest]; const before = await Promise.all(paths.map(path => readFile(path)));
 await f.cli(['artboard', 'replace'], { schemaVersion: 1, taskId: f.taskId, baseTaskRevision: 3, artboard: { id: f.boards[0].id, name: 'Missing', semanticSlot: 'desktop', width: 800, height: 600, html: `<img src='/assets/${'a'.repeat(64)}'>` } });
 const report = await exportPdf(f.context, { ...f.input, overwrite: true });
 expect(report).toMatchObject({ pageCount: 0, results: [{ ok: false, error: { code: 'OBJECT_NOT_FOUND' } }, { ok: false, error: { code: 'PDF_RETAINED' } }], manifestError: { code: 'MANIFEST_RETAINED' } });
 expect(await Promise.all(paths.map(path => readFile(path)))).toEqual(before);
});
it('skips only colliding PNGs, keeps selected order, and names the successful batch', async () => {
 const f = await setup(); await mkdir(f.outputDirectory); const name = `Review-${f.boards[0].id}.png`; await writeFile(join(f.outputDirectory, name), 'old');
 const report = await exportPng(f.context, { ...f.input, exportName: 'Review', artboardIds: [f.boards[1].id, f.boards[0].id] });
 expect(report).toMatchObject({ conflicts: [name], results: [{ artboardId: f.boards[1].id, ok: true }, { artboardId: f.boards[0].id, ok: false, error: { code: 'DESTINATION_EXISTS' } }] });
 expect(report.manifest).toBe(join(f.outputDirectory, 'Review.png.manifest.json')); expect(await readFile(join(f.outputDirectory, name), 'utf8')).toBe('old');
 const calls = (await readFile(join(f.root, 'capture.log'), 'utf8')).trim().split('\n').map(line => JSON.parse(line) as string[]); expect(calls.filter(args => args[0] === 'goto' && args.some(value => value.endsWith('.dc.html')))).toHaveLength(1);
});
it('keeps successful replacement results and recovery paths on finalization cleanup failure', async () => {
 const f = await setup(); await exportPdf(f.context, f.input);
 interceptPublisherBridge(async (op, forward) => { if (op.op === 'unlink' && String(op.name).startsWith('payload-')) throw new BridgeError(13); return forward(); });
 const report = await exportPdf(f.context, { ...f.input, overwrite: true });
 expect(report).toMatchObject({ results: [{ ok: true }, { ok: true }], cleanupError: { code: 'CLEANUP_FAILED' }, rolledBack: false });
 expect(report.affectedDestinations).toHaveLength(2); for (const path of report.affectedDestinations!) expect((await readFile(path)).length).toBeGreaterThan(0);
});
it('publishes only successful PNG replacements while retaining a failed old board and unrelated files', async () => {
 const f = await setup(); const old = await exportPng(f.context, f.input); const failedPath = old.results[0]!.destination; const previous = await readFile(failedPath); await writeFile(join(f.outputDirectory, 'unselected.png'), 'keep');
 await f.cli(['artboard', 'replace'], { schemaVersion: 1, taskId: f.taskId, baseTaskRevision: 3, artboard: { id: f.boards[0].id, name: 'Missing', semanticSlot: 'desktop', width: 800, height: 600, html: `<img src='/assets/${'a'.repeat(64)}'>` } });
 const report = await exportPng(f.context, { ...f.input, overwrite: true, artboardIds: [f.boards[1].id, f.boards[0].id] });
 expect(report.results).toMatchObject([{ artboardId: f.boards[1].id, ok: true }, { artboardId: f.boards[0].id, ok: false, error: { code: 'OBJECT_NOT_FOUND' } }]);
 expect(await readFile(failedPath)).toEqual(previous); expect(await readFile(join(f.outputDirectory, 'unselected.png'), 'utf8')).toBe('keep'); expect(JSON.parse(await readFile(report.manifest, 'utf8'))).toEqual(report);
});
