import { spawn } from 'node:child_process';
import { builtinModules } from 'node:module';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { build } from 'vite';
let root: string; let childEntry: string;
beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), 'dc-shared-assets-')); await mkdir(join(root, 'tmp'));
  const builtins = new Set(builtinModules.flatMap(name => [name, `node:${name}`]));
  await build({ configFile: false, logLevel: 'silent', build: { target: 'node22', outDir: join(root, 'bundle'), lib: { entry: resolve('packages/cli/test/fixtures/staging-http-child.ts'), formats: ['es'], fileName: () => 'child.mjs' }, rollupOptions: { external: name => builtins.has(name) || name.startsWith('node:') } } });
  childEntry = join(root, 'bundle/child.mjs');
});
afterAll(async () => { if (root) await rm(root, { recursive: true, force: true }); });
it.each(['repeated', 'concurrent', 'abort', 'close'])('keeps held staging assets available across %s requests without terminating the HTTP child', async scenario => {
  const result = await new Promise<{ code: number | null; stdout: string; fatalHandleError: boolean }>((done, reject) => {
    const child = spawn(process.execPath, [childEntry, join(root, scenario), resolve('packages/cli/test/fixtures/screenshot-400x300.png'), scenario], { env: { ...process.env, TMPDIR: join(root, 'tmp') }, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = ''; let stderr = ''; const timer = setTimeout(() => child.kill('SIGKILL'), 15000);
    child.stdout.on('data', part => { stdout += String(part); }); child.stderr.on('data', part => { stderr += String(part); }); child.on('error', reject);
    child.on('close', code => { clearTimeout(timer); done({ code, stdout, fatalHandleError: /ERR_OUT_OF_RANGE|EBADF|file closed/.test(stderr) }); });
  });
  expect(result).toEqual({ code: 0, stdout: JSON.stringify({ ok: true, scenario }), fatalHandleError: false });
}, 20000);
