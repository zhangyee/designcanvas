import { constants } from 'node:fs';
import { lstat, open, readdir, realpath } from 'node:fs/promises';
import type { FileHandle } from 'node:fs/promises';
import { createServer } from 'node:http';
import { join, resolve, sep } from 'node:path';
import { Readable } from 'node:stream';
import { parse, serialize } from 'parse5';
import type { DefaultTreeAdapterMap } from 'parse5';
import { generate, parse as parseCss, walk } from 'css-tree';
import { DesignCanvasError, assetType } from '@designcanvas/core';

import { calibrationHtml } from './capture-calibration.js';
import { inspectPrivateExportDirectory } from './secure-publisher.js';

const CSP = "default-src 'none'; img-src 'self' data:; font-src 'self' data:; style-src 'unsafe-inline'; script-src 'none'; connect-src 'none'; base-uri 'none'; form-action 'none'";
const boardName = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}\.dc\.html$/;
const unsafe = () => new DesignCanvasError('UNSAFE_PATH', 'Export staging must contain private local files');
function rewriteAssets(html: string, prefix: string): string {
  const tree = parse(html);
  const url = (value: string) => /^\/assets\/[a-f0-9]{64}$/.test(value) ? prefix + value : value;
  const css = (value: string, context: 'stylesheet' | 'declarationList') => {
    const tree = parseCss(value, { context, parseCustomProperty: true });
    walk(tree, node => { if (node.type === 'Url') node.value = url(node.value); }); return generate(tree);
  };
  const visit = (node: DefaultTreeAdapterMap['node']) => {
    if ('attrs' in node) {
      for (const attr of node.attrs) {
        if (['src', 'href'].includes(attr.name)) attr.value = url(attr.value);
        if (attr.name === 'style') attr.value = css(attr.value, 'declarationList');
      }
      if (node.tagName === 'style') for (const child of node.childNodes) if ('value' in child) child.value = css(child.value, 'stylesheet');
    }
    if ('childNodes' in node) node.childNodes.forEach(visit);
  };
  visit(tree); return serialize(tree);
}
// Each response owns its iterator and position. Destroying it must never close
// the staging server's validated FileHandle or advance another request's reads.
async function* assetChunks(file: FileHandle, size: number): AsyncGenerator<Buffer> {
  let position = 0;
  while (position < size) {
    const chunk = Buffer.allocUnsafe(Math.min(64 * 1024, size - position));
    const { bytesRead } = await file.read(chunk, 0, chunk.length, position);
    if (!bytesRead) throw new Error('Staged asset ended before its validated length');
    position += bytesRead;
    yield chunk.subarray(0, bytesRead);
  }
}
/** Capture a fixed file allowlist. Requests never resolve client paths on disk. */
export async function startStagingServer(input: { root: string; token: string }): Promise<{ prefix: string; close(): Promise<void> }> {
  if (!/^[A-Za-z0-9_-]{43}$/.test(input.token)) throw new DesignCanvasError('INVALID_INPUT', 'Invalid export credential');
  const root = await lstat(input.root);
  if (!root.isDirectory() || root.isSymbolicLink() || root.uid !== process.getuid?.() || (root.mode & 0o777) !== 0o700 || resolve(await realpath(input.root)).split(sep).includes('.designcanvas')) throw unsafe();
  const inspection = await inspectPrivateExportDirectory(input.root);
  if (inspection.identity !== `${root.dev}:${root.ino}`) throw unsafe();
  const prefixPath = `/e/${input.token}`;
  const files = new Map<string, { body?: Buffer; file?: FileHandle; size: number; type: string }>();
  const handles: FileHandle[] = [];
  try {
    for (const name of await readdir(input.root)) {
      if (!boardName.test(name) && !/^[a-f0-9]{64}$/.test(name)) continue;
      const entry = await lstat(join(input.root, name));
      if (!entry.isFile() || entry.isSymbolicLink()) continue;
      const file = await open(join(input.root, name), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK); handles.push(file);
      const inspected = await inspectPrivateExportDirectory(input.root, [name]);
      const stat = await file.stat(); if (inspected.files[name] !== `${stat.dev}:${stat.ino}`) throw unsafe();
      const currentRoot = await lstat(input.root);
      if (stat.dev !== entry.dev || stat.ino !== entry.ino || !stat.isFile() || stat.nlink !== 1 || stat.uid !== root.uid || (stat.mode & 0o777) !== 0o600 || currentRoot.dev !== root.dev || currentRoot.ino !== root.ino || currentRoot.isSymbolicLink()) throw unsafe();
      if (boardName.test(name)) {
        const html = rewriteAssets(await file.readFile('utf8'), prefixPath);
        const body = Buffer.from(html); files.set(`${prefixPath}/${name}`, { body, size: body.length, type: 'text/html; charset=utf-8' });
      } else {
        const head = Buffer.alloc(Math.min(512, stat.size)); await file.read(head, 0, head.length, 0); const type = assetType(head);
        if (type !== 'application/octet-stream') files.set(`${prefixPath}/assets/${name}`, { file, size: stat.size, type });
      }
    }
    const server = createServer((request, response) => {
      response.setHeader('Content-Security-Policy', CSP); response.setHeader('Cache-Control', 'no-store'); response.setHeader('X-Content-Type-Options', 'nosniff'); response.setHeader('Referrer-Policy', 'no-referrer');
      if (request.method !== 'GET' && request.method !== 'HEAD') { response.writeHead(405); response.end(); return; }
      let item = files.get(request.url ?? '');
      if (!item && request.url?.startsWith(`${prefixPath}/_capture/`)) {
        const match = /^([1-9][0-9]*)\/([1-9][0-9]*)\/(1|2|3|0\.5|0\.25)\.html$/.exec(request.url.slice(`${prefixPath}/_capture/`.length));
        if (match) {
          try { const body = Buffer.from(calibrationHtml(Number(match[1]), Number(match[2]), Number(match[3]))); item = { body, size: body.length, type: 'text/html; charset=utf-8' }; }
          catch { /* Invalid or over-budget geometry is not an authorized route. */ }
        }
      }
      if (!item) { response.writeHead(404); response.end(); return; }
      response.writeHead(200, { 'Content-Type': item.type, 'Content-Length': item.size });
      if (request.method === 'HEAD') { response.end(); return; }
      if (item.body) response.end(item.body);
      else { const stream = Readable.from(assetChunks(item.file!, item.size), { objectMode: false, highWaterMark: 64 * 1024 }); stream.on('error', () => response.destroy()); response.on('close', () => stream.destroy()); stream.pipe(response); }
    });
    await new Promise<void>((done, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', done); });
    const address = server.address(); if (!address || typeof address === 'string') throw unsafe();
    return { prefix: `http://127.0.0.1:${address.port}${prefixPath}`, async close() { server.closeAllConnections(); await new Promise<void>((done, reject) => server.close(error => error ? reject(error) : done())); await Promise.all(handles.map(file => file.close())); } };
  } catch (error) { await Promise.all(handles.map(file => file.close())); throw error; }
}
