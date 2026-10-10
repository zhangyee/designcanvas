import { constants } from 'node:fs';
import { open } from 'node:fs/promises';
import { Readable } from 'node:stream';
import { createBrotliDecompress, createInflate } from 'node:zlib';
import type { FileHandle } from 'node:fs/promises';
import { parse } from 'parse5';
import type { DefaultTreeAdapterMap } from 'parse5';
import { parse as parseCss, walk } from 'css-tree';
import { DesignCanvasError } from './errors.js';
import { getObject, getObjectSize } from './object-store.js';
import type { TaskContext } from './paths.js';
import type { TaskManifestV1 } from './schema.js';
import { ArtboardDocumentV1Schema, parseWritableManifest } from './schema.js';
import { projectArtboard } from './projection.js';

export const assetMediaTypes = ['image/png', 'image/jpeg', 'image/gif', 'image/webp', 'font/woff', 'font/woff2'] as const;
export type AssetMediaType = typeof assetMediaTypes[number];
const invalid = () => new DesignCanvasError('INVALID_ASSET', 'Asset bytes must be a complete passive PNG, JPEG, GIF, WebP, WOFF or WOFF2 of the declared media type');
export function assetType(bytes: Uint8Array): AssetMediaType | 'application/octet-stream' {
  const b = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (b.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) return 'image/png';
  if (b[0] === 255 && b[1] === 216 && b[2] === 255) return 'image/jpeg';
  if (/^GIF8[79]a$/.test(b.subarray(0, 6).toString())) return 'image/gif';
  if (b.subarray(0, 4).toString() === 'RIFF' && b.subarray(8, 12).toString() === 'WEBP') return 'image/webp';
  if (b.subarray(0, 4).toString() === 'wOFF') return 'font/woff';
  if (b.subarray(0, 4).toString() === 'wOF2') return 'font/woff2';
  return 'application/octet-stream';
}
async function read(file: FileHandle, offset: number, size: number, total: number): Promise<Buffer> {
  if (!Number.isSafeInteger(offset) || !Number.isSafeInteger(size) || offset < 0 || size < 0 || offset > total - size) throw invalid();
  const bytes = Buffer.alloc(size); const { bytesRead } = await file.read(bytes, 0, size, offset); if (bytesRead !== size) throw invalid(); return bytes;
}
const crcTable = Array.from({ length: 256 }, (_, index) => { let crc = index; for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0); return crc >>> 0; });
const woffTags = ['cmap', 'head', 'hhea', 'hmtx', 'maxp', 'name', 'OS/2', 'post', 'cvt ', 'fpgm', 'glyf', 'loca', 'prep', 'CFF ', 'VORG', 'EBDT', 'EBLC', 'gasp', 'hdmx', 'kern', 'LTSH', 'PCLT', 'VDMX', 'vhea', 'vmtx', 'BASE', 'GDEF', 'GPOS', 'GSUB', 'EBSC', 'JSTF', 'MATH', 'CBDT', 'CBLC', 'COLR', 'CPAL', 'SVG ', 'sbix', 'acnt', 'avar', 'bdat', 'bloc', 'bsln', 'cvar', 'fdsc', 'feat', 'fmtx', 'fvar', 'gvar', 'hsty', 'just', 'lcar', 'mort', 'morx', 'opbd', 'prop', 'trak', 'Zapf', 'Silf', 'Glat', 'Gloc', 'Feat', 'Sill'];
function requiredFontTables(tags: Set<string>, flavor: number) {
  if (['head', 'hhea', 'hmtx', 'maxp', 'cmap', 'name', 'post'].some(tag => !tags.has(tag)) || (flavor === 0x00010000 ? !tags.has('glyf') || !tags.has('loca') : !tags.has('CFF ') && !tags.has('CFF2'))) throw invalid();
}
async function* fileChunks(file: FileHandle, start: number, length: number, total: number) {
  let position = start; let remaining = length; while (remaining) { const chunk = await read(file, position, Math.min(1024 * 1024, remaining), total); position += chunk.length; remaining -= chunk.length; yield chunk; }
}
async function validateCompressed(file: FileHandle, offset: number, packed: number, total: number, expected: number, brotli: boolean, chunk: (bytes: Buffer) => void = () => {}) {
  const source = Readable.from(fileChunks(file, offset, packed, total)); const decoder = brotli ? createBrotliDecompress() : createInflate(); let size = 0;
  source.on('error', error => decoder.destroy(error)); source.pipe(decoder);
  try { for await (const bytes of decoder) { size += bytes.length; if (size > expected) throw invalid(); chunk(bytes as Buffer); } if (size !== expected || decoder.bytesWritten !== packed) throw invalid(); }
  catch { throw invalid(); } finally { source.destroy(); decoder.destroy(); }
}

/** Structural preflight, not an entropy decoder. Constraints come from the
 * WebP RIFF/lossless specifications and RFC 6386 section 9.1. All reads remain
 * fixed-size; container dimensions do not allocate pixel buffers. */
async function validateWebp(file: FileHandle, total: number, head: Buffer): Promise<void> {
  if (head.readUInt32LE(4) !== total - 8 || total % 2 || head.readUInt32LE(4) > 0xfffffff6) throw invalid();
  const knownChunks = new Set(['VP8X', 'ICCP', 'ANIM', 'ANMF', 'ALPH', 'VP8 ', 'VP8L', 'EXIF', 'XMP ']);
  const chunkAt = async (offset: number, end: number) => {
    if (offset > end - 8) throw invalid(); const header = await read(file, offset, 8, total); const type = header.subarray(0, 4).toString(); const size = header.readUInt32LE(4); const next = offset + 8 + size + size % 2;
    if (!size && knownChunks.has(type) || next > end || size % 2 && (await read(file, next - 1, 1, total))[0] !== 0) throw invalid();
    return { type, start: offset + 8, size, next };
  };
  type Chunk = Awaited<ReturnType<typeof chunkAt>>;
  const bitstream = async (chunk: Chunk) => {
    if (chunk.type === 'VP8L') {
      if (chunk.size <= 5) throw invalid(); const header = await read(file, chunk.start, 5, total); const bits = header.readUInt32LE(1);
      if (header[0] !== 0x2f || bits >>> 29) throw invalid();
      return { width: (bits & 0x3fff) + 1, height: ((bits >>> 14) & 0x3fff) + 1, lossless: true, alpha: Boolean(bits & 0x10000000) };
    }
    if (chunk.type !== 'VP8 ' || chunk.size <= 10) throw invalid(); const header = await read(file, chunk.start, 10, total); const tag = header.readUIntLE(0, 3); const partition = tag >>> 5;
    const width = header.readUInt16LE(6) & 0x3fff; const height = header.readUInt16LE(8) & 0x3fff;
    if (tag & 1 || ((tag >>> 1) & 7) > 3 || !(tag & 16) || !partition || partition >= chunk.size - 10 || !header.subarray(3, 6).equals(Buffer.from([0x9d, 0x01, 0x2a])) || !width || !height) throw invalid();
    return { width, height, lossless: false, alpha: false };
  };
  type Image = Awaited<ReturnType<typeof bitstream>>;
  const checkAlpha = async (chunk: Chunk, image?: Image) => {
    if (chunk.size <= 1) throw invalid(); const flags = (await read(file, chunk.start, 1, total))[0]!;
    if (flags & 0xc0 || (flags & 3) > 1 || ((flags >>> 4) & 3) > 1 || image && (image.lossless || !(flags & 3) && chunk.size !== 1 + image.width * image.height)) throw invalid();
  };
  const first = await chunkAt(12, total);
  if (first.type !== 'VP8X') { await bitstream(first); if (first.next !== total) throw invalid(); return; }
  if (first.size !== 10) throw invalid(); const extended = await read(file, first.start, 10, total); const flags = extended[0]!;
  const width = extended.readUIntLE(4, 3) + 1; const height = extended.readUIntLE(7, 3) + 1;
  if (flags & 0xc1 || extended.subarray(1, 4).some(byte => byte !== 0) || width * height > 0xffffffff) throw invalid();
  const animation = Boolean(flags & 2); const seen = new Set<string>(); let image: Image | undefined; let alpha: Chunk | undefined; let frames = 0; let hasAlpha = false; let alphaPossible = false; let offset = first.next; let unknownTail = false;
  while (offset < total) {
    const chunk = await chunkAt(offset, total); offset = chunk.next;
    // RIFF extensions may follow completed reconstruction, but cannot split it.
    // Skip only their bounded payload ranges; do not allocate/read payload bytes.
    if (!knownChunks.has(chunk.type)) { if (animation ? !frames : !image) throw invalid(); unknownTail = true; continue; }
    if (unknownTail) throw invalid();
    if (['ICCP', 'EXIF', 'XMP ', 'ANIM'].includes(chunk.type)) {
      if (seen.has(chunk.type)) throw invalid(); seen.add(chunk.type);
      if (chunk.type === 'ICCP' && (image || alpha || frames || seen.has('ANIM'))) throw invalid();
      if (chunk.type === 'ANIM' && (!animation || chunk.size !== 6 || frames || image || alpha)) throw invalid();
    } else if (chunk.type === 'ALPH') {
      if (animation || image || alpha) throw invalid(); await checkAlpha(chunk); alpha = chunk;
    } else if (['VP8 ', 'VP8L'].includes(chunk.type)) {
      if (animation || image) throw invalid(); image = await bitstream(chunk);
      if (image.width !== width || image.height !== height) throw invalid(); if (alpha) await checkAlpha(alpha, image);
      hasAlpha = Boolean(alpha) || image.alpha; alphaPossible = Boolean(alpha) || image.lossless;
    } else if (chunk.type === 'ANMF') {
      if (!animation || !seen.has('ANIM') || chunk.size <= 16) throw invalid(); const header = await read(file, chunk.start, 16, total);
      const frameWidth = header.readUIntLE(6, 3) + 1; const frameHeight = header.readUIntLE(9, 3) + 1;
      if (header[15]! & 0xfc || header.readUIntLE(0, 3) * 2 + frameWidth > width || header.readUIntLE(3, 3) * 2 + frameHeight > height) throw invalid();
      let position = chunk.start + 16; const end = chunk.start + chunk.size; let frameImage: Image | undefined; let frameAlpha: Chunk | undefined;
      while (position < end) {
        const part = await chunkAt(position, end); position = part.next;
        if (part.type === 'ALPH' && !frameAlpha && !frameImage) { await checkAlpha(part); frameAlpha = part; }
        else if (['VP8 ', 'VP8L'].includes(part.type) && !frameImage) { frameImage = await bitstream(part); if (frameAlpha) await checkAlpha(frameAlpha, frameImage); }
        else if (!knownChunks.has(part.type) && frameImage) continue;
        else throw invalid();
      }
      if (!frameImage || frameImage.width !== frameWidth || frameImage.height !== frameHeight || position !== end) throw invalid();
      frames++; hasAlpha ||= Boolean(frameAlpha) || frameImage.alpha; alphaPossible ||= Boolean(frameAlpha) || frameImage.lossless;
    } else throw invalid();
  }
  if (offset !== total || (animation ? !frames || !seen.has('ANIM') : !image) || Boolean(flags & 32) !== seen.has('ICCP') || Boolean(flags & 8) !== seen.has('EXIF') || Boolean(flags & 4) !== seen.has('XMP ') || hasAlpha && !(flags & 16) || flags & 16 && !alphaPossible) throw invalid();
}

/** Validate media containers with bounded reads; encoded or native bytes never
 * become one giant Buffer. Unknown/active formats and container trailers fail. */
export async function validateAssetFile(path: string, declared: AssetMediaType): Promise<void> {
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const stat = await file.stat(); const total = stat.size;
    if (!stat.isFile() || stat.uid !== process.getuid?.() || (stat.mode & 0o777) !== 0o600 || total < 12) throw invalid();
    const head = await read(file, 0, Math.min(48, total), total); if (assetType(head) !== declared) throw invalid();
    if (declared === 'image/png') {
      let offset = 8; let header = false; let image = false; let end = false;
      while (offset < total) {
        const chunk = await read(file, offset, 8, total); const size = chunk.readUInt32BE(0); const type = chunk.subarray(4).toString();
        if (!/^[A-Za-z]{4}$/.test(type) || offset > total - size - 12 || end) throw invalid();
        if (!header && type !== 'IHDR') throw invalid();
        if (type === 'IHDR') { if (header || size !== 13) throw invalid(); const h = await read(file, offset + 8, 13, total); if (!h.readUInt32BE(0) || !h.readUInt32BE(4) || ![0, 2, 3, 4, 6].includes(h[9]!) || ![1, 2, 4, 8, 16].includes(h[8]!) || h[10] || h[11] || h[12]! > 1) throw invalid(); header = true; }
        if (type === 'IDAT') image = true;
        if (type === 'IEND') { if (size !== 0 || !image) throw invalid(); end = true; }
        let crc = 0xffffffff; let position = offset + 4; let remaining = size + 4;
        while (remaining) { const part = await read(file, position, Math.min(1024 * 1024, remaining), total); for (const byte of part) crc = (crc >>> 8) ^ crcTable[(crc ^ byte) & 255]!; position += part.length; remaining -= part.length; }
        if (((crc ^ 0xffffffff) >>> 0) !== (await read(file, offset + size + 8, 4, total)).readUInt32BE(0)) throw invalid();
        offset += size + 12;
      }
      if (!end) throw invalid();
    } else if (declared === 'image/jpeg') {
      let offset = 2; let frame = false; let image = false; let end = false; let scan = false;
      // Sequential buffered scanner keeps entropy-coded image data bounded.
      let cache = Buffer.alloc(0); let cacheStart = -1;
      const byte = async (position: number) => { if (position >= total) throw invalid(); if (position < cacheStart || position >= cacheStart + cache.length) { cacheStart = position; cache = await read(file, position, Math.min(64 * 1024, total - position), total); } return cache[position - cacheStart]!; };
      while (offset < total) {
        if (scan) { if (await byte(offset++) !== 255) continue; while (await byte(offset) === 255) offset++; const marker = await byte(offset++); if (marker === 0 || (marker >= 208 && marker <= 215)) continue; offset -= 2; scan = false; }
        if (await byte(offset++) !== 255) throw invalid(); while (await byte(offset) === 255) offset++;
        const marker = await byte(offset++); if (marker === 217) { end = true; break; }
        if (marker === 216 || marker === 0 || (marker >= 208 && marker <= 215)) throw invalid();
        const size = (await byte(offset)) * 256 + await byte(offset + 1); if (size < 2 || offset > total - size) throw invalid();
        if (marker >= 192 && marker <= 207 && ![196, 200, 204].includes(marker)) { if (size < 8 || !(await byte(offset + 3) * 256 + await byte(offset + 4)) || !(await byte(offset + 5) * 256 + await byte(offset + 6))) throw invalid(); frame = true; }
        if (marker === 218) { image = true; scan = true; }
        offset += size;
      }
      if (!frame || !image || !end || offset !== total) throw invalid();
    } else if (declared === 'image/gif') {
      if (total < 14 || !head.readUInt16LE(6) || !head.readUInt16LE(8)) throw invalid();
      let offset = 13 + ((head[10]! & 128) ? 3 * (1 << ((head[10]! & 7) + 1)) : 0); let image = false; let ended = false;
      const blocks = async () => { while (true) { const size = (await read(file, offset++, 1, total))[0]!; if (!size) return; if (offset > total - size) throw invalid(); offset += size; } };
      while (offset < total) { const marker = (await read(file, offset++, 1, total))[0];
        if (marker === 59) { ended = true; break; }
        if (marker === 33) { await read(file, offset++, 1, total); await blocks(); }
        else if (marker === 44) { const descriptor = await read(file, offset, 9, total); if (!descriptor.readUInt16LE(4) || !descriptor.readUInt16LE(6)) throw invalid(); offset += 9 + ((descriptor[8]! & 128) ? 3 * (1 << ((descriptor[8]! & 7) + 1)) : 0); const code = (await read(file, offset++, 1, total))[0]!; if (code < 2 || code > 8) throw invalid(); await blocks(); image = true; }
        else throw invalid();
      }
      if (!image || !ended || offset !== total) throw invalid();
    } else if (declared === 'image/webp') {
      await validateWebp(file, total, head);
    } else {
      const woff2 = declared === 'font/woff2'; const headerSize = woff2 ? 48 : 44;
      if (total < headerSize || head.readUInt32BE(8) !== total || !head.readUInt16BE(12) || head.readUInt16BE(14) !== 0 || ![0x00010000, 0x4f54544f].includes(head.readUInt32BE(4))) throw invalid();
      const tables = head.readUInt16BE(12); if (head.readUInt32BE(16) < 12 + tables * 16) throw invalid();
      if (woff2) {
        let offset = 48; let expected = 0; const tags = new Set<string>(); const entries: { tag: string; version: number; length: number }[] = [];
        const uint128 = async () => { let value = 0; for (let index = 0; index < 5; index++) { const digit = (await read(file, offset++, 1, total))[0]!; if (index === 0 && digit === 128 || value > 0x01ffffff) throw invalid(); value = value * 128 + (digit & 127); if (!(digit & 128)) return value; } throw invalid(); };
        for (let index = 0; index < tables; index++) {
          const flags = (await read(file, offset++, 1, total))[0]!; const version = flags >>> 6; let tag: string;
          if ((flags & 63) === 63) { tag = (await read(file, offset, 4, total)).toString(); offset += 4; } else tag = woffTags[flags & 63]!;
          if (tag === 'SVG ' || tags.has(tag) || !/^[ -~]{4}$/.test(tag)) throw invalid(); tags.add(tag); const original = await uint128(); if (!original) throw invalid();
          const glyph = tag === 'glyf' || tag === 'loca'; if (glyph ? ![0, 3].includes(version) : tag === 'hmtx' ? ![0, 1].includes(version) : version !== 0) throw invalid();
          const transformed = glyph ? version === 0 : version !== 0; const length = transformed ? await uint128() : original;
          if (tag === 'loca' && transformed && (length !== 0 || entries.at(-1)?.tag !== 'glyf' || entries.at(-1)?.version !== 0)) throw invalid();
          entries.push({ tag, version, length }); expected += length;
        }
        requiredFontTables(tags, head.readUInt32BE(4)); const compressed = head.readUInt32BE(20); if (!compressed || offset > total - compressed) throw invalid();
        await validateCompressed(file, offset, compressed, total, expected, true);
        // Optional metadata/private blocks must fit after the compressed block;
        // unclaimed trailers or overlapping data cannot hide another format.
        let end = offset + compressed;
        for (const [position, size] of [[head.readUInt32BE(28), head.readUInt32BE(32)], [head.readUInt32BE(40), head.readUInt32BE(44)]]) {
          if (!position) { if (size) throw invalid(); continue; } if (!size || position! % 4 || position! < end || position! - end > 3 || position! > total - size!) throw invalid(); end = position! + size!;
        }
        if (total - end > 3 || (await read(file, end, total - end, total)).some(byte => byte !== 0)) throw invalid();
      }
      else {
        if (tables > Math.floor((total - 44) / 20)) throw invalid(); let sfnt = 12 + tables * 16; const ranges: [number, number][] = []; const tags = new Set<string>();
        for (let index = 0; index < tables; index++) { const entry = await read(file, 44 + index * 20, 20, total); const tag = entry.subarray(0, 4).toString(); const offset = entry.readUInt32BE(4); const packed = entry.readUInt32BE(8); const length = entry.readUInt32BE(12);
          if (tag === 'SVG ' || tags.has(tag) || offset % 4 || offset < 44 + tables * 20 || !length || !packed || packed > length || offset > total - packed || ranges.some(range => offset < range[1] && offset + packed > range[0])) throw invalid();
          tags.add(tag); ranges.push([offset, offset + packed]); sfnt += length + (4 - length % 4) % 4;
          let actual = 0; let checksum = 0;
          const consume = (bytes: Buffer) => { for (const byte of bytes) { if (tag !== 'head' || actual < 8 || actual >= 12) checksum = (checksum + ((byte << ((3 - actual % 4) * 8)) >>> 0)) >>> 0; actual++; } };
          if (packed < length) await validateCompressed(file, offset, packed, total, length, false, consume); else for await (const bytes of fileChunks(file, offset, packed, total)) consume(bytes);
          if (actual !== length || checksum !== entry.readUInt32BE(16)) throw invalid();
        }
        requiredFontTables(tags, head.readUInt32BE(4)); if (sfnt !== head.readUInt32BE(16)) throw invalid();
      }
    }
  } finally { await file.close(); }
}

export function projectionAssetObjects(projection: string): Set<string> {
  const found = new Set<string>();
  const url = (value: string) => { const match = /^\/assets\/([a-f0-9]{64})$/.exec(value); if (match) found.add(match[1]!); };
  const css = (value: string, context: 'stylesheet' | 'declarationList') => { walk(parseCss(value, { context, parseCustomProperty: true }), node => { if (node.type === 'Url') url(node.value); }); };
  const visit = (node: DefaultTreeAdapterMap['node']) => { if ('attrs' in node) { for (const attribute of node.attrs) { if (['src', 'href'].includes(attribute.name)) url(attribute.value); if (attribute.name === 'style') css(attribute.value, 'declarationList'); } if (node.tagName === 'style') for (const child of node.childNodes) if ('value' in child) css(child.value, 'stylesheet'); } if ('childNodes' in node) node.childNodes.forEach(visit); };
  visit(parse(projection)); return found;
}
export function projectionReferencesAsset(projection: string, sha: string): boolean { return projectionAssetObjects(projection).has(sha); }

/** A permitted local resource needs a slash. HTML entities and CSS escapes can
 * encode it, so only trees containing none of those three introducers are a
 * proven empty fast path. Everything else still uses the canonical projection. */
function mayContainResource(value: import('./schema.js').JsonValue): boolean {
  if (typeof value === 'string') return /[/&\\]/.test(value);
  if (Array.isArray(value)) return value.some(mayContainResource);
  if (value && typeof value === 'object') return Object.entries(value).some(([key, child]) => /[/&\\]/.test(key) || mayContainResource(child));
  return false;
}

/** Ownership, current render references and retained snapshots all contribute to
 * the unique-byte quota. Immutable history/JSON and orphan staging do not. */
export async function reachableAssetObjects(task: TaskContext, manifest: TaskManifestV1, documents = new Map<string, import('./schema.js').ArtboardDocumentV1>()): Promise<Set<string>> {
  const assets = new Set<string>(); const seen = new Set<string>();
  const visit = async (body: TaskManifestV1, current: boolean) => {
    for (const asset of body.assets ?? []) { await getObjectSize(task, asset.object); assets.add(asset.object); }
    for (const ref of body.variants.flatMap(variant => variant.artboards)) {
      const document = current && documents.has(ref.id) ? documents.get(ref.id)! : ArtboardDocumentV1Schema.parse(JSON.parse(Buffer.from(await getObject(task, ref.object)).toString()));
      if (mayContainResource(document.projectData)) for (const asset of projectionAssetObjects(projectArtboard(document))) assets.add(asset);
    }
    for (const snapshot of body.snapshots) { if (seen.has(snapshot.manifestObject)) continue; seen.add(snapshot.manifestObject); await visit(parseWritableManifest(JSON.parse(Buffer.from(await getObject(task, snapshot.manifestObject)).toString())), false); }
  };
  await visit(manifest, true); return assets;
}
export async function reachableAssetBytes(task: TaskContext, manifest: TaskManifestV1, documents?: Map<string, import('./schema.js').ArtboardDocumentV1>): Promise<number> {
  let bytes = 0;
  for (const sha of await reachableAssetObjects(task, manifest, documents)) {
    try { bytes += await getObjectSize(task, sha); } catch (error) { if (!(error instanceof DesignCanvasError) || error.code !== 'OBJECT_NOT_FOUND') throw error; /* Missing render resources retain per-artboard export failures; owned roots are checked above. */ }
  }
  return bytes;
}
