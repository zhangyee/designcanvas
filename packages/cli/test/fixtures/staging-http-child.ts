import { randomBytes, randomUUID, createHash } from 'node:crypto';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { get } from 'node:http';
import { join } from 'node:path';
import { startStagingServer } from '../../src/export/staging-server.js';

const [root, pngPath, scenario] = process.argv.slice(2) as [string, string, string];
await mkdir(root, { mode: 0o700 });
const sha = 'a'.repeat(64); const bytes = Buffer.alloc(8 * 1024 * 1024 + 17, 42);
(await readFile(pngPath)).copy(bytes);
await writeFile(join(root, sha), bytes, { mode: 0o600 });
const ids = [randomUUID(), randomUUID()];
for (const id of ids) await writeFile(join(root, `${id}.dc.html`), `<img src="/assets/${sha}">`, { mode: 0o600 });
const server = await startStagingServer({ root, token: randomBytes(32).toString('base64url') });
const assetUrl = `${server.prefix}/assets/${sha}`;
const expected = createHash('sha256').update(bytes).digest('hex');
async function read(url = assetUrl) {
  const response = await fetch(url); if (response.status !== 200 || response.headers.get('content-length') !== String(bytes.length)) throw Error('Bad asset response');
  const hash = createHash('sha256'); let size = 0;
  for await (const part of response.body!) { if (part.length > 1024 * 1024) throw Error('Unbounded response chunk'); hash.update(part); size += part.length; }
  if (size !== bytes.length || hash.digest('hex') !== expected) throw Error('Asset bytes changed');
}
if (scenario === 'repeated') {
  for (const id of ids) {
    const html = await (await fetch(`${server.prefix}/${id}.dc.html`)).text();
    const path = /src="([^"]+)"/.exec(html)![1]!;
    await read(new URL(path, server.prefix).href);
  }
  // The held inode remains authoritative even if the original pathname changes.
  await rename(join(root, sha), join(root, 'held-asset'));
  await writeFile(join(root, sha), 'replacement must never be served', { mode: 0o600 });
  await read();
  const head = await fetch(assetUrl, { method: 'HEAD' });
  if (head.status !== 200 || (await head.arrayBuffer()).byteLength) throw Error('HEAD changed');
  await read();
} else if (scenario === 'concurrent') {
  await Promise.all(Array.from({ length: 6 }, () => read())); await read();
} else if (scenario === 'abort') {
  await new Promise<void>((done, reject) => {
    const request = get(assetUrl, response => response.once('data', () => { response.destroy(); done(); })); request.on('error', reject);
  });
  await read(); await read();
} else if (scenario === 'close') {
  await new Promise<void>((done, reject) => {
    const request = get(assetUrl, response => { response.pause(); done(); }); request.on('error', reject);
  });
}
await server.close();
let closed = false; try { await fetch(assetUrl); } catch { closed = true; }
if (!closed) throw Error('Server still reachable after close');
process.stdout.write(JSON.stringify({ ok: true, scenario }));
