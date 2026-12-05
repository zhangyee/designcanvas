import { exportNames } from './naming.js';
import { finishExport, validateExportMetadata } from './metadata.js';
import { constants as bufferConstants } from 'node:buffer';
import { writeFile } from 'node:fs/promises';
import { createCaptionAtlas, readCaptionRegions, presentationBounds, type CaptionRegion, type CaptionAtlas } from './canvas-presentation.js';
import { randomBytes, randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { PDFDocument, PDFNumber, PDFName, PDFRawStream, decodePDFRawStream, rgb, clip, endPath, popGraphicsState, pushGraphicsState, rectangle } from 'pdf-lib';
import { canonicalCanvasSections, DesignCanvasError } from '@designcanvas/core';
import type { JsonValue, ProjectContext } from '@designcanvas/core';
import { prepareExport, validateExportOptions } from './prepare.js';
import type { ExportInput, ItemResult } from './prepare.js';
import type { ExportReport } from './png.js';
import { captureArtboard, closeExportTab, createExportTab } from './orca-capture.js';
import { startStagingServer } from './staging-server.js';
import { createExportStaging, sweepExportStaging } from './staging-area.js';
import { openPublisher } from './secure-publisher.js';
import { exportFailure, publicationAborted, publishArtifacts } from './publish.js';

interface Size { width: number; height: number }
type PdfScale = 2 | 1 | 0.5 | 0.25;
interface PdfPage { png: Buffer; logicalSize: Size; pageSize: Size; captureScale?: PdfScale }
interface CanvasRectangle extends Size { id?: string; x: number; y: number }
function validateCanvasPdfNumbers(values: number[]): void {
  // Finite JS numbers can still become invalid PDF tokens in the bundled
  // serializer (for example its exponent expansion for 1e-310 overflows).
  if (!values.every(value => Number.isFinite(value) && /^-?(?:\d+\.?\d*|\.\d+)$/.test(PDFNumber.of(value).toString()))) throw new DesignCanvasError('INVALID_DIMENSIONS', 'PDF canvas numbers cannot be serialized');
}
export function planCanvasPdf(rectangles: CanvasRectangle[]) {
  if (!rectangles.length || rectangles.some(rect => rect.x + rect.width <= rect.x || rect.y + rect.height <= rect.y || ![rect.x, rect.y, rect.x + rect.width, rect.y + rect.height].every(value => Number.isFinite(value) && Number.isSafeInteger(Math.ceil(Math.abs(value)))) || ![rect.width, rect.height].every(value => Number.isFinite(value) && value > 0 && Number.isSafeInteger(Math.ceil(value))))) throw new DesignCanvasError('INVALID_DIMENSIONS', 'PDF canvas dimensions cannot be represented');
  const x = Math.min(...rectangles.map(rect => rect.x)), y = Math.min(...rectangles.map(rect => rect.y));
  const width = Math.max(...rectangles.map(rect => rect.x + rect.width)) - x, height = Math.max(...rectangles.map(rect => rect.y + rect.height)) - y;
  if (![width, height].every(value => Number.isFinite(value) && value > 0 && Number.isSafeInteger(Math.ceil(value)))) throw new DesignCanvasError('INVALID_DIMENSIONS', 'PDF canvas dimensions cannot be represented');
  const scale = Math.min(1, 14400 / width, 14400 / height);
  const pageSize = { width: Math.min(14400, width * scale), height: Math.min(14400, height * scale) };
  if (![pageSize.width, pageSize.height, ...rectangles.flatMap(rect => [rect.width * scale, rect.height * scale])].every(value => Number.isFinite(value) && value > 0)) throw new DesignCanvasError('INVALID_DIMENSIONS', 'Scaled PDF canvas dimensions cannot be represented');
  validateCanvasPdfNumbers([pageSize.width, pageSize.height, ...rectangles.flatMap(rect => [(rect.x - x) * scale, pageSize.height - (rect.y - y) * scale - rect.height * scale, rect.width * scale, rect.height * scale])]);
  return { x, y, scale, pageSize };
}
/** The host captures an opaque backing surface even for transparent CSS. The
 * atlas contains color-on-theme and filtered-white-on-black panels in ONE
 * screenshot. The latter retains coverage for every glyph, including emoji;
 * unmatting the former preserves intrinsic colors and antialiased edges.
 * Only public pdf-lib APIs are used; no PNG codec or extra capture is needed. */
async function embedCaptionAtlas(document: PDFDocument, png: Buffer, atlas: CaptionAtlas) {
  const image = await document.embedPng(png);
  const { width, height } = image, scale = atlas.captureScale;
  const invalid = () => new DesignCanvasError('INVALID_CAPTION_METRICS', 'Canvas caption raster could not be verified');
  if (![width, height].every(value => Number.isSafeInteger(value) && value > 0) || width * height > 64_000_000 || width !== atlas.width * scale || height !== atlas.height * scale || height % 2) throw invalid();
  await image.embed();
  const stream = document.context.lookup(image.ref);
  if (!(stream instanceof PDFRawStream) || stream.dict.get(PDFName.of('ColorSpace'))?.toString() !== '/DeviceRGB' || stream.dict.get(PDFName.of('BitsPerComponent'))?.toString() !== '8') throw invalid();
  const pixels = decodePDFRawStream(stream).decode();
  if (pixels.length !== width * height * 3) throw invalid();
  const panelPixels = width * height / 2, maskOffset = panelPixels * 3;
  // Every 64px slot ends with at least four blank rows. Sample both actual
  // backing colors so a host color profile cannot leave an opaque fringe.
  const matte = pixels.slice(maskOffset - 3, maskOffset);
  const black = pixels[pixels.length - 3]!;
  if (black === 255) throw invalid();
  const alpha = new Uint8Array(width * height);
  for (let index = 0; index < panelPixels; index++) {
    const offset = index * 3;
    const coverage = Math.max(0, Math.min(1, (pixels[maskOffset + offset]! - black) / (255 - black)));
    alpha[index] = Math.round(coverage * 255);
    for (let channel = 0; channel < 3; channel++) {
      pixels[offset + channel] = coverage === 0 ? 0 : Math.round(Math.max(0, Math.min(255, (pixels[offset + channel]! - matte[channel]! * (1 - coverage)) / coverage)));
    }
  }
  // The mask panel remains fully transparent in the PDF. All caption regions
  // reference only the color panel, preserving the existing clip geometry.
  const mask = document.context.register(document.context.flateStream(alpha, { Type: 'XObject', Subtype: 'Image', Width: width, Height: height, BitsPerComponent: 8, ColorSpace: 'DeviceGray', Decode: [0, 1] }));
  document.context.assign(image.ref, document.context.flateStream(pixels, { Type: 'XObject', Subtype: 'Image', Width: width, Height: height, BitsPerComponent: 8, ColorSpace: 'DeviceRGB', SMask: mask }));
  return image;
}
export async function composeCanvasPdf(sources: (PdfPage & { rectangle: CanvasRectangle })[], plan: ReturnType<typeof planCanvasPdf>, captions?: { atlas: CaptionAtlas; png: Buffer; regions: CaptionRegion[] }): Promise<Buffer> {
  validateCanvasPdfNumbers([plan.pageSize.width, plan.pageSize.height]);
  const document = await PDFDocument.create();
  const page = document.addPage([plan.pageSize.width, plan.pageSize.height]);
  let drawCaption: ((region: CaptionRegion) => void) | undefined;
  if (captions) {
    const color = captions.atlas.background;
    page.drawRectangle({ x: 0, y: 0, ...plan.pageSize, color: rgb(parseInt(color.slice(1, 3), 16) / 255, parseInt(color.slice(3, 5), 16) / 255, parseInt(color.slice(5, 7), 16) / 255) });
    const image = await embedCaptionAtlas(document, captions.png, captions.atlas);
    const ratio = plan.scale / captions.atlas.presentation.zoom;
    drawCaption = (region: CaptionRegion) => {
      const x = (region.rectangle.x - plan.x) * plan.scale;
      const top = plan.pageSize.height - (region.rectangle.y - plan.y) * plan.scale;
      const width = region.rectangle.width * plan.scale, height = region.rectangle.height * plan.scale;
      validateCanvasPdfNumbers([x, top - height, width, height, x - region.source.x * ratio, top + region.source.y * ratio - captions.atlas.height * ratio, captions.atlas.width * ratio, captions.atlas.height * ratio]);
      page.pushOperators(pushGraphicsState(), rectangle(x, top - height, width, height), clip(), endPath());
      page.drawImage(image, { x: x - region.source.x * ratio, y: top + region.source.y * ratio - captions.atlas.height * ratio, width: captions.atlas.width * ratio, height: captions.atlas.height * ratio });
      page.pushOperators(popGraphicsState());
    };
    for (const region of captions.regions.filter(region => !region.artboardId)) drawCaption(region);
  }
  for (const source of sources) {
    const image = await document.embedPng(source.png);
    const x = (source.rectangle.x - plan.x) * plan.scale;
    const top = plan.pageSize.height - (source.rectangle.y - plan.y) * plan.scale;
    const width = image.width / source.captureScale! * plan.scale, height = image.height / source.captureScale! * plan.scale;
    const logicalWidth = source.logicalSize.width * plan.scale, logicalHeight = source.logicalSize.height * plan.scale;
    validateCanvasPdfNumbers([x, top - logicalHeight, logicalWidth, logicalHeight, top - height, width, height]);
    page.pushOperators(pushGraphicsState(), rectangle(x, top - logicalHeight, logicalWidth, logicalHeight), clip(), endPath());
    page.drawImage(image, { x, y: top - height, width, height });
    page.pushOperators(popGraphicsState());
  }
  // Studio section heads precede the cards in the auto stacking layer; every
  // board header has z-index:2 and must remain above later overlapping cards.
  const drawnBoards = new Set(sources.map(source => source.rectangle.id));
  for (const region of captions?.regions ?? []) if (region.artboardId && drawnBoards.has(region.artboardId)) drawCaption?.(region);
  return Buffer.from(await document.save());
}
export function planPdfCapture(logicalSize: Size): { captureScale: PdfScale; viewport: Size; pixelSize: Size; pageSize: Size } {
  const { width, height } = logicalSize;
  if (![width, height].every(value => Number.isFinite(value) && value > 0 && Number.isSafeInteger(Math.ceil(value)))) throw new DesignCanvasError('INVALID_DIMENSIONS', 'PDF logical dimensions cannot be represented');
  const pageScale = Math.min(1, 14400 / width, 14400 / height);
  // The common proportional scale can round its limiting product one ULP
  // above 14400 (for example 16653 * (14400 / 16653)). Normalize only that
  // boundary roundoff; both metadata and serialized PDF retain the hard cap.
  const pageSize = { width: Math.min(14400, width * pageScale), height: Math.min(14400, height * pageScale) };
  for (const captureScale of [2, 1, 0.5, 0.25] as const) {
    // Orca requires integral viewport dimensions. Reciprocal-scale multiples
    // avoid depending on browser rounding when capturing below 1x.
    const quantum = captureScale < 1 ? 1 / captureScale : 1;
    const viewport = { width: Math.ceil(width / quantum) * quantum, height: Math.ceil(height / quantum) * quantum };
    const pixelSize = { width: viewport.width * captureScale, height: viewport.height * captureScale };
    if ([viewport.width, viewport.height, pixelSize.width, pixelSize.height].every(value => Number.isSafeInteger(value) && value > 0) && pixelSize.width * pixelSize.height <= 64_000_000) return { captureScale, viewport, pixelSize, pageSize };
  }
  throw new DesignCanvasError('EXPORT_TOO_LARGE', 'PDF capture exceeds the 64 million pixel budget at every supported scale');
}
export async function composePdf(pages: PdfPage[]): Promise<Buffer> {
  const document = await PDFDocument.create();
  for (const source of pages) {
    const { logicalSize, pageSize } = source;
    if (![logicalSize.width, logicalSize.height, pageSize.width, pageSize.height].every(value => Number.isFinite(value) && value > 0) || Math.max(pageSize.width, pageSize.height) > 14400) throw new DesignCanvasError('INVALID_DIMENSIONS', 'PDF page dimensions cannot be represented');
    const image = await document.embedPng(source.png);
    const page = document.addPage([pageSize.width, pageSize.height]);
    // Preserve capture PPI. Extra viewport edge pixels remain outside the page;
    // mapping them onto the logical rectangle would distort fractional boards.
    const width = source.captureScale === undefined ? pageSize.width : image.width / source.captureScale * (pageSize.width / logicalSize.width);
    const height = source.captureScale === undefined ? pageSize.height : image.height / source.captureScale * (pageSize.height / logicalSize.height);
    page.pushOperators(pushGraphicsState(), rectangle(0, 0, pageSize.width, pageSize.height), clip(), endPath());
    page.drawImage(image, { x: 0, y: pageSize.height - height, width, height });
    page.pushOperators(popGraphicsState());
  }
  return Buffer.from(await document.save());
}
export function exportPdf(project: ProjectContext, input: ExportInput & { includeManifest?: true | undefined }): Promise<ExportReport & { manifest: string }>;
export function exportPdf(project: ProjectContext, input: ExportInput): Promise<ExportReport>;
export async function exportPdf(project: ProjectContext, input: ExportInput): Promise<ExportReport> {
  validateExportOptions(input, 'pdf');
  const names = exportNames('pdf', input);
  await sweepExportStaging(); const area = await createExportStaging();
  let publisher: Awaited<ReturnType<typeof openPublisher>> | undefined;
  let server: Awaited<ReturnType<typeof startStagingServer>> | undefined; let pageId: string | undefined; let keepOwnership = false;
  try {
    const prepared = await prepareExport(project, input, 'pdf', area.root);
    const sections = input.pdfLayout === 'canvas' ? canonicalCanvasSections(prepared.manifest, prepared.documents, input.canvasPresentation?.zoom) : [];
    const canvasBoards = sections.flatMap(section => section.boards).filter(board => prepared.ids.includes(board.id));
    let canvasPlan = input.pdfLayout === 'canvas' ? planCanvasPdf(canvasBoards) : undefined;
    const atlas = input.canvasPresentation ? createCaptionAtlas(sections, prepared.manifest, prepared.ids, input.canvasPresentation) : undefined;
    let captions: { atlas: CaptionAtlas; png: Buffer; regions: CaptionRegion[] } | undefined;
    let captionError: unknown;
    // A PDF combines all successful boards. Its inherent Buffer limit is not
    // the single-screenshot 256 MiB PNG policy or an aggregate batch quota.
    publisher = await openPublisher({ canonicalRoot: project.dataRoot, outputDirectory: input.outputDirectory, overwrite: input.overwrite === true, maximumFileBytes: bufferConstants.MAX_LENGTH });
    const output = publisher; const results = new Map<string, ItemResult>(prepared.preparationErrors); const pages: (PdfPage & { artboardId: string })[] = [];
    const resultFor = (id: string): ItemResult => {
      const board = prepared.artboards.find(board => board.artboardId === id);
      return results.get(id) ?? { artboardId: id, taskRevision: prepared.manifest.taskRevision, artboardRevision: board?.artboardRevision ?? null, destination: join(output.path, names.artifact('')), logicalSize: board ? { width: board.width, height: board.height } : null, pixelSize: null, ok: false };
    };
    try {
      const artifacts = [...new Set(prepared.ids.map(id => names.artifact(id)))];
      const conflicts = await output.inspect(input.includeManifest === false ? artifacts : [...artifacts, names.manifest]);
      if (input.includeManifest !== false && input.overwrite && conflicts.includes(names.manifest)) await validateExportMetadata(output, names.manifest, artifacts, 'pdf');
      const ordered = canvasPlan ? canvasBoards.flatMap(rect => prepared.artboards.filter(board => board.artboardId === rect.id)) : prepared.artboards;
      const capturable = ordered.filter(board => {
        if (input.overwrite || !conflicts.includes(names.artifact(board.artboardId))) return true;
        results.set(board.artboardId, { ...resultFor(board.artboardId), error: { code: 'DESTINATION_EXISTS', message: 'An export with this name already exists' } }); return false;
      });
      if (capturable.length) {
        const atlasProjection = atlas ? `${randomUUID()}.dc.html` : undefined;
        if (atlas) await writeFile(join(area.root, atlasProjection!), atlas.html, { mode: 0o600, flag: 'wx' });
        server = await startStagingServer({ root: area.root, token: randomBytes(32).toString('base64url') });
        pageId = await createExportTab(project.root);
        await area.recordPage({ id: pageId, worktree: project.root, url: 'about:blank' });
        if (atlas) {
          try {
            const pageUrl = `${server.prefix}/${atlasProjection!}`;
            const png = await captureArtboard({ beforeNavigate: url => area.recordPage({ id: pageId!, worktree: project.root, url }), pageId, worktree: project.root, pageUrl, width: atlas.width, height: atlas.height, scale: atlas.captureScale });
            const regions = await readCaptionRegions(atlas, { pageId, worktree: project.root, pageUrl });
            canvasPlan = planCanvasPdf(presentationBounds(canvasBoards, regions, atlas.presentation.zoom));
            captions = { atlas, png, regions };
          } catch (error) { if (publicationAborted(error)) throw error; captionError = error; }
        }
        for (const board of capturable) {
          const result = resultFor(board.artboardId); results.set(board.artboardId, result);
          try {
            if (captionError) throw captionError;
            const capture = planPdfCapture({ width: board.width, height: board.height });
            result.captureScale = capture.captureScale; result.pixelSize = capture.pixelSize; result.pageSize = canvasPlan?.pageSize ?? capture.pageSize;
            const pageUrl = `${server.prefix}/${board.projection}`;
            const png = await captureArtboard({ beforeNavigate: url => area.recordPage({ id: pageId!, worktree: project.root, url }), pageId, worktree: project.root, pageUrl, ...capture.viewport, scale: capture.captureScale });
            pages.push({ artboardId: board.artboardId, png, logicalSize: result.logicalSize!, pageSize: capture.pageSize, captureScale: capture.captureScale }); result.ok = true;
          } catch (error) { if (publicationAborted(error)) throw error; result.error = exportFailure(error); }
        }
      }
      if (pages.length) {
        try {
          const bytes = canvasPlan ? await composeCanvasPdf(pages.map(page => ({ ...page, rectangle: canvasBoards.find(rect => rect.id === page.artboardId)! })), canvasPlan, captions && { ...captions, regions: captions.regions.filter(region => !region.artboardId || pages.some(page => page.artboardId === region.artboardId)) }) : await composePdf(pages);
          await publishArtifacts(output, [{ name: names.artifact(''), bytes }]);
        }
        catch (error) {
          if (publicationAborted(error)) throw error;
          if (error instanceof DesignCanvasError && error.code === 'DESTINATION_EXISTS' && !conflicts.includes(names.artifact(''))) conflicts.push(names.artifact(''));
          for (const result of results.values()) if (result.ok) { result.ok = false; result.error = exportFailure(error); }
        }
      }
      await output.finish();
      const report: ExportReport = { schemaVersion: 1, taskId: input.taskId, taskRevision: prepared.manifest.taskRevision, format: 'pdf', scale: 2, pdfLayout: input.pdfLayout ?? 'pages', pageCount: [...results.values()].some(result => result.ok) ? canvasPlan ? 1 : pages.length : 0, results: prepared.ids.map(id => ({ ...resultFor(id), destination: join(output.path, names.artifact('')) })), ...(input.includeManifest === false ? {} : { manifest: join(output.path, names.manifest) }), rolledBack: false, ...(conflicts.length ? { conflicts } : {}) };
      return await finishExport(output, report, names.manifest, input.overwrite === true, conflicts);
    } catch (error) {
      if (!publicationAborted(error)) throw error;
      const outcome = error.details as { rolledBack: boolean; affectedDestinations: string[] };
      const failed = prepared.ids.map(id => { const result = resultFor(id); return { ...result, ok: false, pixelSize: result.error ? result.pixelSize : null, destination: outcome.affectedDestinations.find(path => path.endsWith('/' + names.artifact(''))) ?? (input.overwrite ? join(output.path, names.artifact('')) : ''), error: result.error ?? exportFailure(error) }; });
      throw new DesignCanvasError(error.code, error.message, { details: { schemaVersion: 1, taskId: input.taskId, taskRevision: prepared.manifest.taskRevision, format: 'pdf', scale: 2, results: failed, rolledBack: outcome.rolledBack, affectedDestinations: outcome.affectedDestinations } as unknown as JsonValue });
    }
  } finally {
    if (pageId) { try { await closeExportTab(pageId, project.root); } catch { keepOwnership = true; } }
    try { await server?.close(); } finally { await publisher?.close(); if (!keepOwnership) await area.close(); }
  }
}
