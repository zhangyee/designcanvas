import { mkdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { PDFDocument } from 'pdf-lib';
import { afterEach, expect, it, vi } from 'vitest';
import { exportFixture } from './fixtures/export-artboards.js';

afterEach(() => vi.unstubAllEnvs());

it('exports all PNG scales and both PDF layouts through the packaged WebKit renderer with Orca unavailable', async () => {
  const f = await exportFixture(false);
  vi.stubEnv('ORCA_CLI_COMMAND', join(f.root, 'missing-orca'));
  vi.stubEnv('DESIGNCANVAS_EXPORT_BACKEND', undefined);
  const outputDirectory = join(f.root, 'exports');
  await mkdir(outputDirectory);
  const input = { schemaVersion: 1, taskId: f.taskId, outputDirectory, includeManifest: false };
  for (const scale of [1, 2, 3]) {
    const png = await f.cli(['export', 'png'], { ...input, scale, exportName: `scale-${scale}` });
    expect(png.envelope, png.stdout + png.stderr).toMatchObject({ ok: true, data: { scale } });
    expect(png.envelope.data.results).toHaveLength(2);
    for (const result of png.envelope.data.results) {
      expect(result.ok).toBe(true);
      const bytes = await readFile(result.destination);
      expect(bytes.subarray(0, 8)).toEqual(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
      expect([bytes.readUInt32BE(16), bytes.readUInt32BE(20)]).toEqual([result.logicalSize.width * scale, result.logicalSize.height * scale]);
    }
  }
  for (const [pdfLayout, pageCount] of [['pages', 2], ['canvas', 1]] as const) {
    const pdf = await f.cli(['export', 'pdf'], {
      ...input, pdfLayout, exportName: pdfLayout,
      ...(pdfLayout === 'canvas' ? { canvasPresentation: { theme: 'dark', zoom: 0.5 } } : {}),
    });
    expect(pdf.envelope, pdf.stdout + pdf.stderr).toMatchObject({ ok: true, data: { pageCount, pdfLayout } });
    expect(pdf.envelope.data.results.every((result: { ok: boolean }) => result.ok)).toBe(true);
    const document = await PDFDocument.load(await readFile(join(outputDirectory, `${pdfLayout}.pdf`)));
    expect(document.getPageCount()).toBe(pageCount);
    if (pdfLayout === 'pages') expect(document.getPages().map(page => page.getSize())).toEqual([{ width: 800, height: 600 }, { width: 390, height: 844 }]);
  }
}, 120_000);
