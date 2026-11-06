import { readOrcaScreenshot } from './secure-publisher.js';
import { captureGeometry, verifyCalibration } from './capture-calibration.js';
import { DesignCanvasError } from '@designcanvas/core';
import { checkOrcaCapture, checkOrcaHost, orcaJson, OrcaHostError, selectLocalWorktree } from '../hosts/orca.js';

const crcTable = Array.from({ length: 256 }, (_, value) => { let crc = value; for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0); return crc >>> 0; });
function validPng(bytes: Buffer): boolean {
  if (bytes.length < 45 || !bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) return false;
  let offset = 8; let header = false; let image = false;
  while (offset <= bytes.length - 12) {
    const size = bytes.readUInt32BE(offset); const type = bytes.toString('ascii', offset + 4, offset + 8);
    if (size > bytes.length - offset - 12 || !/^[A-Za-z]{4}$/.test(type) || !header && type !== 'IHDR') return false;
    if (type === 'IHDR') { if (header || size !== 13) return false; header = true; }
    if (type === 'IDAT') image = true;
    let crc = 0xffffffff;
    for (let position = offset + 4; position < offset + size + 8; position++) crc = (crc >>> 8) ^ crcTable[(crc ^ bytes[position]!) & 255]!;
    if (((crc ^ 0xffffffff) >>> 0) !== bytes.readUInt32BE(offset + size + 8)) return false;
    offset += size + 12;
    if (type === 'IEND') return size === 0 && image && offset === bytes.length;
  }
  return false;
}
export async function createExportTab(worktree: string): Promise<string> {
  await checkOrcaHost(); await checkOrcaCapture();
  const selector = await selectLocalWorktree(worktree);
  const result = await orcaJson<{ browserPageId?: unknown }>('tab create', ['--url', 'about:blank', '--worktree', selector]);
  if (typeof result?.browserPageId !== 'string' || !result.browserPageId) throw new DesignCanvasError('EXPORT_FAILED', 'Orca did not create an export tab');
  return result.browserPageId;
}
export async function closeExportTab(pageId: string, worktree: string): Promise<void> {
  const selector = await selectLocalWorktree(worktree);
  await orcaJson('tab close', ['--page', pageId, '--worktree', selector]);
}
export type CaptureScale = 1 | 2 | 3 | 0.5 | 0.25;
export async function captureArtboard(input: { pageUrl: string; width: number; height: number; scale: CaptureScale; pageId: string; worktree: string; beforeNavigate?: (url: string) => Promise<void> }): Promise<Buffer> {
  const { width, height, scale } = input;
  const pixels = captureGeometry(width, height, scale);
  const calibrationUrl = new URL(`_capture/${width}/${height}/${scale}.html`, new URL('.', input.pageUrl)).href;
  const selector = await selectLocalWorktree(input.worktree);
  const page = ['--page', input.pageId, '--worktree', selector];
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      for (const calibration of [true, false]) {
        const pageUrl = calibration ? calibrationUrl : input.pageUrl;
        await input.beforeNavigate?.(pageUrl);
        // Navigation result may echo the credential; never expose or retain it.
        await orcaJson('goto', [...page, '--url', pageUrl]);
        await orcaJson('viewport', [...page, '--width', String(width), '--height', String(height), '--scale', String(scale)]);
        // Orca 1.4.244 wait --load hangs after an already completed navigation.
        // The documented predicate observes readiness without modifying the page.
        const ready = `document.readyState === 'complete' && Array.from(document.images).every(image => image.complete && image.naturalWidth > 0) && (!document.fonts || document.fonts.status === 'loaded')`;
        await orcaJson('wait', [...page, '--fn', ready, '--timeout', '5000'], { timeoutMs: 6000 });
        const result = await orcaJson<{ data?: unknown; format?: unknown; path?: unknown; expiresAt?: unknown }>('full-screenshot', [...page, '--format', 'png'], { timeoutMs: 15000, maximumBytes: 256 * 1024 * 1024 });
        if (result?.format !== 'png' || typeof result.data !== 'string' && typeof result.path !== 'string') throw new OrcaHostError('ORCA_UNSUPPORTED_VERSION');
        let bytes: Buffer;
        if (typeof result.data === 'string') {
          if (!result.data.length || result.data.length % 4 !== 0 || !/^[A-Za-z0-9+/]+={0,2}$/.test(result.data)) throw new DesignCanvasError('INVALID_SCREENSHOT', 'Orca returned an invalid PNG');
          bytes = Buffer.from(result.data, 'base64');
        } else bytes = await readOrcaScreenshot(result.path, result.expiresAt);
        if (!validPng(bytes)) throw new DesignCanvasError('INVALID_SCREENSHOT', 'Orca returned an invalid PNG');
        if (bytes.readUInt32BE(16) !== width * scale || bytes.readUInt32BE(20) !== height * scale) throw new DesignCanvasError('CAPTURE_DIMENSIONS_MISMATCH', 'Captured PNG dimensions do not match the requested artboard');
        if (calibration) verifyCalibration(bytes, pixels.width, pixels.height, scale);
        else return bytes;
      }
    } catch (error) {
      if (error instanceof OrcaHostError && error.code === 'OPEN_TIMEOUT') { if (attempt === 0) continue; throw new DesignCanvasError('EXPORT_TIMEOUT', 'Artboard capture timed out after one retry'); }
      throw error;
    }
  }
  throw new DesignCanvasError('EXPORT_FAILED', 'Artboard capture failed');
}
