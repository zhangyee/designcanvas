import { readFile } from 'node:fs/promises';
import { brotliCompressSync, deflateSync } from 'node:zlib';
import { resolve } from 'node:path';

// A real 1x1 passive PNG. The fixture stays outside the packed package.
export const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64');
// Genuine Chromium WebP encodings of a synthetic 2x3 canvas, with its optional
// ICC profile removed. No remote/user assets or native decoder mocks.
export const webpVp8 = Buffer.from('UklGRjoAAABXRUJQVlA4IC4AAADQAQCdASoCAAMAAMASJZACdLoB+AADsAD++to//z0z4JOwfbL/52DYl2vAAAAA', 'base64');
export const webpVp8l = Buffer.from('UklGRh4AAABXRUJQVlA4TBEAAAAvAYAAAAdQqKIUr/+BiOh/AAA=', 'base64');
export const webpAlphaVp8 = Buffer.from('UklGRlwAAABXRUJQVlA4WAoAAAAQAAAAAQAAAgAAQUxQSAcAAAAAgICAgICAAFZQOCAuAAAA0AEAnQEqAgADAADAEiWQAnS6AfgAA7AA/vraP/89M+CTsH2y/+dg2JdrwAAAAA==', 'base64');
export const webpAlphaVp8l = Buffer.from('UklGRjAAAABXRUJQVlA4WAoAAAAQAAAAAQAAAgAAVlA4TBEAAAAvAYAAEAdQqKIUr4CBiOh/AAA=', 'base64');
export function webpChunk(type: string, payload: Buffer): Buffer {
  const header = Buffer.alloc(8); header.write(type); header.writeUInt32LE(payload.length, 4); return Buffer.concat([header, payload, Buffer.alloc(payload.length % 2)]);
}
export function webpContainer(...chunks: Buffer[]): Buffer {
  const header = Buffer.alloc(12); header.write('RIFF'); header.writeUInt32LE(4 + chunks.reduce((size, chunk) => size + chunk.length, 0), 4); header.write('WEBP', 8); return Buffer.concat([header, ...chunks]);
}
export function webpAnimation(): Buffer {
  const canvas = Buffer.from(webpAlphaVp8l.subarray(20, 30)); canvas[0] = 2;
  const frame = Buffer.alloc(16); frame.writeUIntLE(1, 6, 3); frame.writeUIntLE(2, 9, 3); frame.writeUIntLE(100, 12, 3);
  return webpContainer(webpChunk('VP8X', canvas), webpChunk('ANIM', Buffer.alloc(6)), webpChunk('ANMF', Buffer.concat([frame, webpVp8l.subarray(12)])));
}
/** RIFF extension data after completed reconstruction, including odd zero padding. */
export function webpUnknownTail(position: 'extended' | 'frame', payload = Buffer.from([1, 2, 3])): Buffer {
  const tail = webpChunk('dcZZ', payload);
  if (position === 'frame') {
    const animation = webpAnimation();
    return webpContainer(animation.subarray(12, 30), animation.subarray(30, 44), webpChunk('ANMF', Buffer.concat([animation.subarray(52), tail])));
  }
  const canvas = Buffer.from(webpAlphaVp8l.subarray(20, 30)); canvas[0] = 0;
  return webpContainer(webpChunk('VP8X', canvas), webpVp8l.subarray(12), tail);
}
export function assetOperation(bytes = png, mediaType = 'image/png') {
  return { type: 'asset.import', encoding: 'base64', mediaType, data: bytes.toString('base64') };
}

/** Convert the installed, real codicon sfnt font into a standards-compliant WOFF. */
export async function woffFont(): Promise<Buffer> {
  const ttf = await readFile(resolve('node_modules/playwright-core/lib/vite/recorder/assets/codicon-DCmgc-ay.ttf'));
  const count = ttf.readUInt16BE(4);
  const header = Buffer.alloc(44 + count * 20);
  header.write('wOFF'); ttf.copy(header, 4, 0, 4); header.writeUInt16BE(count, 12);
  let sfntSize = 12 + count * 16; let offset = header.length;
  const bodies: Buffer[] = [];
  for (let index = 0; index < count; index++) {
    const entry = 12 + index * 16; const tableOffset = ttf.readUInt32BE(entry + 8); const length = ttf.readUInt32BE(entry + 12);
    const source = ttf.subarray(tableOffset, tableOffset + length); const compressed = deflateSync(source);
    const body = compressed.length < source.length ? compressed : source;
    const record = 44 + index * 20; ttf.copy(header, record, entry, entry + 4);
    header.writeUInt32BE(offset, record + 4); header.writeUInt32BE(body.length, record + 8); header.writeUInt32BE(length, record + 12); ttf.copy(header, record + 16, entry + 4, entry + 8);
    const padding = Buffer.alloc((4 - body.length % 4) % 4); bodies.push(body, padding); offset += body.length + padding.length;
    sfntSize += length + (4 - length % 4) % 4;
  }
  header.writeUInt32BE(offset, 8); header.writeUInt32BE(sfntSize, 16);
  return Buffer.concat([header, ...bodies]);
}
export async function woff2Font(): Promise<Buffer> {
  const ttf = await readFile(resolve('node_modules/playwright-core/lib/vite/recorder/assets/codicon-DCmgc-ay.ttf')); const count = ttf.readUInt16BE(4);
  const known = ['cmap', 'head', 'hhea', 'hmtx', 'maxp', 'name', 'OS/2', 'post', 'cvt ', 'fpgm', 'glyf', 'loca', 'prep', 'CFF ', 'VORG', 'EBDT', 'EBLC', 'gasp', 'hdmx', 'kern', 'LTSH', 'PCLT', 'VDMX'];
  const base128 = (value: number) => { const digits = [value & 127]; while (value = Math.floor(value / 128)) digits.unshift((value & 127) | 128); return Buffer.from(digits); };
  const directory: Buffer[] = []; const tables: Buffer[] = []; let sfntSize = 12 + count * 16;
  for (let index = 0; index < count; index++) { const entry = 12 + index * 16; const tag = ttf.subarray(entry, entry + 4).toString(); const length = ttf.readUInt32BE(entry + 12); const position = ttf.readUInt32BE(entry + 8); const tagIndex = known.indexOf(tag);
    directory.push(Buffer.from([(tagIndex === -1 ? 63 : tagIndex) | (['glyf', 'loca'].includes(tag) ? 192 : 0)])); if (tagIndex === -1) directory.push(Buffer.from(tag)); directory.push(base128(length)); tables.push(ttf.subarray(position, position + length)); sfntSize += length + (4 - length % 4) % 4;
  }
  const compressed = brotliCompressSync(Buffer.concat(tables)); const entries = Buffer.concat(directory); const header = Buffer.alloc(48); header.write('wOF2'); header.writeUInt32BE(0x00010000, 4); header.writeUInt32BE(48 + entries.length + compressed.length, 8); header.writeUInt16BE(count, 12); header.writeUInt32BE(sfntSize, 16); header.writeUInt32BE(compressed.length, 20);
  return Buffer.concat([header, entries, compressed]);
}
export function forgedFont(type: 'woff' | 'woff2'): Buffer {
  const bytes = Buffer.alloc(type === 'woff' ? 80 : 64); bytes.write(type === 'woff' ? 'wOFF' : 'wOF2'); bytes.writeUInt32BE(0x00010000, 4); bytes.writeUInt32BE(bytes.length, 8); bytes.writeUInt16BE(1, 12); bytes.writeUInt32BE(type === 'woff' ? 44 : 32, 16);
  if (type === 'woff') { bytes.write('head', 44); bytes.writeUInt32BE(64, 48); bytes.writeUInt32BE(16, 52); bytes.writeUInt32BE(16, 56); } else bytes.writeUInt32BE(1, 20);
  bytes.write('<script>bad()</script>', type === 'woff' ? 64 : 48); return bytes;
}

function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (const byte of bytes) { crc ^= byte; for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0); }
  return (crc ^ 0xffffffff) >>> 0;
}
/** Valid PNG with inert ancillary padding; useful for exact real-byte quota fixtures. */
export function paddedPng(size: number, discriminator: number): Buffer {
  const chunk = Buffer.alloc(size - png.length);
  chunk.writeUInt32BE(chunk.length - 12); chunk.write('dcPa', 4); chunk.writeUInt32BE(discriminator, 8);
  chunk.writeUInt32BE(crc32(chunk.subarray(4, -4)), chunk.length - 4);
  return Buffer.concat([png.subarray(0, -12), chunk, png.subarray(-12)]);
}
