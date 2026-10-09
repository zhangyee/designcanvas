import { builtinModules } from 'node:module';
import { chmod } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { build } from 'vite';

const root = fileURLToPath(new URL('.', import.meta.url));
const builtins = new Set(builtinModules.flatMap(name => [name, `node:${name}`]));
await build({
  configFile: false, root, logLevel: 'warn',
  build: {
    target: 'node22', outDir: 'dist', emptyOutDir: true, minify: false,
    lib: { entry: `${root}src/bin.ts`, formats: ['es'], fileName: () => 'bin.js' },
    rollupOptions: { external: name => builtins.has(name) || name.startsWith('node:'), output: { banner: '#!/usr/bin/env node' } },
  },
});
await chmod(`${root}dist/bin.js`, 0o755);
