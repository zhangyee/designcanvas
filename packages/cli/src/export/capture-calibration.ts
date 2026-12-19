import { inflateSync } from 'node:zlib';
import { DesignCanvasError } from '@designcanvas/core';

const unverified = () => new DesignCanvasError('CAPTURE_FIDELITY_UNVERIFIED', 'The renderer could not verify faithful capture at the requested geometry and scale');
const crcTable = Array.from({ length: 256 }, (_, value) => { let crc = value; for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0); return crc >>> 0; });
export function validPng(bytes: Buffer): boolean {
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

export function captureGeometry(width: number, height: number, scale: number): { width: number; height: number } {
  if (![width, height, width * scale, height * scale].every(value => Number.isSafeInteger(value) && value > 0) || ![1, 2, 3, 0.5, 0.25].includes(scale)) throw new DesignCanvasError('INVALID_DIMENSIONS', 'Capture dimensions must produce positive integral pixels');
  if (width * height * scale * scale > 64_000_000) throw new DesignCanvasError('EXPORT_TOO_LARGE', 'Capture exceeds the 64 million pixel budget');
  return { width: width * scale, height: height * scale };
}
/** A passive, independent surface diagnostic; never inserted into an artboard.
 * Every cell has a distinct neutral level, including corners and both edges.
 * Neutral colors avoid host profile conversion between chromatic channels.
 * Integral logical CSS boundaries avoid compositor snapping at scales above 1;
 * integral output-pixel boundaries cover tiny and reciprocal-scale captures. */
export function calibrationHtml(width: number, height: number, scale: number): string {
  const pixels = captureGeometry(width, height, scale);
  const quantum = Math.max(1, scale), unitsX = pixels.width / quantum, unitsY = pixels.height / quantum;
  const columns = Math.min(3, unitsX), rows = Math.min(3, unitsY);
  const cells: string[] = [];
  for (let y = 0; y < rows; y++) for (let x = 0; x < columns; x++) {
    const left = Math.floor(x * unitsX / columns) * quantum, top = Math.floor(y * unitsY / rows) * quantum;
    const right = Math.floor((x + 1) * unitsX / columns) * quantum, bottom = Math.floor((y + 1) * unitsY / rows) * quantum;
    const gray = Math.min(255, (y * 3 + x) * 32);
    cells.push(`<div style="position:absolute;left:${left / scale}px;top:${top / scale}px;width:${(right - left) / scale}px;height:${(bottom - top) / scale}px;background:rgb(${gray},${gray},${gray})"></div>`);
  }
  return `<!doctype html><html><head><meta charset="utf-8"><title>Capture calibration</title><style>html,body{margin:0;padding:0}body{position:relative;width:${width}px;height:${height}px;overflow:hidden}</style></head><body>${cells.join('')}</body></html>`;
}
const paeth = (a: number, b: number, c: number) => { const p = a + b - c; const pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c); return pa <= pb && pa <= pc ? a : pb <= pc ? b : c; };
/** Caller first validates the complete PNG structure, CRCs and exact geometry.
 * Decode only the screenshot encodings we can verify, with an exact output cap
 * derived from the existing 64M pixel policy (at most 320M scanline bytes).
 * This tests the host surface, not arbitrary artboard rendering correctness. */
export function verifyCalibration(bytes: Buffer, width: number, height: number, scale = 1): void {
  try {
    captureGeometry(width, height, 1);
    if (bytes[24] !== 8 || ![2, 6].includes(bytes[25]!) || bytes[26] !== 0 || bytes[27] !== 0 || bytes[28] !== 0) throw unverified();
    const channels = bytes[25] === 6 ? 4 : 3;
    const chunks: Buffer[] = [];
    for (let offset = 8; offset < bytes.length;) {
      const size = bytes.readUInt32BE(offset), type = bytes.toString('ascii', offset + 4, offset + 8);
      if (type === 'IDAT') chunks.push(bytes.subarray(offset + 8, offset + 8 + size));
      else if (/^[A-Z]/.test(type) && !['IHDR', 'IEND'].includes(type)) throw unverified();
      offset += size + 12;
    }
    const compressed = Buffer.concat(chunks); const stride = width * channels; const expected = (stride + 1) * height;
    const result = inflateSync(compressed, { maxOutputLength: expected, info: true });
    // Node's info result is not represented in the older supported @types/node.
    const { buffer: data, engine } = result as unknown as { buffer: Buffer; engine: { bytesWritten: number } };
    if (data.length !== expected || engine.bytesWritten !== compressed.length) throw unverified();
    const quantum = Math.max(1, scale), unitsX = width / quantum, unitsY = height / quantum;
    const columns = Math.min(3, unitsX), rows = Math.min(3, unitsY);
    for (let y = 0; y < height; y++) {
      const offset = y * (stride + 1), filter = data[offset]!;
      if (filter > 4) throw unverified();
      const row = Math.ceil((Math.floor(y / quantum) + 1) * rows / unitsY) - 1;
      for (let i = 0; i < stride; i++) {
        const index = offset + 1 + i;
        const a = i < channels ? 0 : data[index - channels]!, b = y === 0 ? 0 : data[index - stride - 1]!, c = y === 0 || i < channels ? 0 : data[index - stride - 1 - channels]!;
        const predictor = filter === 0 ? 0 : filter === 1 ? a : filter === 2 ? b : filter === 3 ? Math.floor((a + b) / 2) : paeth(a, b, c);
        data[index] = (data[index]! + predictor) & 255;
        const x = Math.floor(i / channels), channel = i % channels;
        const column = Math.ceil((Math.floor(x / quantum) + 1) * columns / unitsX) - 1;
        const expectedColor = channel === 3 ? 255 : Math.min(255, (row * 3 + column) * 32);
        // Neutral code levels differ by at least 31; tolerance stays below half
        // that separation. Do not widen this to accept chromatic profile shifts.
        if (Math.abs(data[index]! - expectedColor) > 8) throw unverified();
      }
    }
  } catch { throw unverified(); }
}
