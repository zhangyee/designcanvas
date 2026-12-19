// Deterministic classic ZIP, STORE (no compression), UTF-8 names, 1980-01-01,
// regular files only, 0644 except the CLI and WebKit helper at 0755.
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
const crcTable = Array.from({ length: 256 }, (_, n) => { for (let k = 0; k < 8; k++) n = n & 1 ? 0xedb88320 ^ (n >>> 1) : n >>> 1; return n >>> 0; });
function crc32(bytes) { let crc = 0xffffffff; for (const byte of bytes) crc = crcTable[(crc ^ byte) & 255] ^ (crc >>> 8); return (crc ^ 0xffffffff) >>> 0; }
export async function skillZipBytes(directory, manifest) {
  const local = []; const central = []; let offset = 0;
  const paths = [...manifest.files.map(file => file.path), 'bundle.json'].sort();
  if (paths.length > 65535) throw new Error('DISTRIBUTION_ZIP_LIMIT');
  for (const path of paths) {
    const bytes = await readFile(join(directory, path)); const entry = manifest.files.find(file => file.path === path);
    if (entry && (entry.size !== bytes.length || entry.sha256 !== createHash('sha256').update(bytes).digest('hex'))) throw new Error('DISTRIBUTION_ZIP_INPUT_CHANGED');
    const name = Buffer.from('designcanvas/' + path); const crc = crc32(bytes);
    if (bytes.length > 0xffffffff || offset + bytes.length + name.length + 30 > 0xffffffff) throw new Error('DISTRIBUTION_ZIP_LIMIT');
    const header = Buffer.alloc(30); header.writeUInt32LE(0x04034b50, 0); header.writeUInt16LE(20, 4); header.writeUInt16LE(0x800, 6); header.writeUInt16LE(33, 12); header.writeUInt32LE(crc, 14); header.writeUInt32LE(bytes.length, 18); header.writeUInt32LE(bytes.length, 22); header.writeUInt16LE(name.length, 26);
    local.push(header, name, bytes);
    const executable = path === 'runtime/cli/dist/bin.js' || path === 'runtime/cli/dist/designcanvas-webkit-capture';
    const record = Buffer.alloc(46); record.writeUInt32LE(0x02014b50); record.writeUInt16LE(0x0314, 4); record.writeUInt16LE(20, 6); record.writeUInt16LE(0x800, 8); record.writeUInt16LE(33, 14); record.writeUInt32LE(crc, 16); record.writeUInt32LE(bytes.length, 20); record.writeUInt32LE(bytes.length, 24); record.writeUInt16LE(name.length, 28); record.writeUInt32LE(((executable ? 0o100755 : 0o100644) * 65536) >>> 0, 38); record.writeUInt32LE(offset, 42);
    central.push(record, name); offset += header.length + name.length + bytes.length;
  }
  const directoryBytes = Buffer.concat(central); const end = Buffer.alloc(22); end.writeUInt32LE(0x06054b50); end.writeUInt16LE(paths.length, 8); end.writeUInt16LE(paths.length, 10); end.writeUInt32LE(directoryBytes.length, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...local, directoryBytes, end]);
}
