import { builtinModules } from 'node:module';
import { chmod, cp, mkdir, rm, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { build } from 'vite';
import { auditRuntime, runtimeInventoryPlugin } from '../../scripts/check-licenses.mjs';

const root = fileURLToPath(new URL('.', import.meta.url));
// A prior release build may leave obsolete native assets. Never redistribute them.
await rm(`${root}dist/native`, { recursive: true, force: true });
await rm(`${root}.native`, { recursive: true, force: true });
const builtins = new Set(builtinModules.flatMap(name => [name, `node:${name}`]));
await build({
  configFile: false, root, logLevel: 'warn', plugins: [runtimeInventoryPlugin()],
  build: {
    target: 'node22', outDir: 'dist', emptyOutDir: true, minify: false,
    lib: { entry: `${root}src/bin.ts`, formats: ['es'], fileName: () => 'bin.js' },
    rollupOptions: { external: name => builtins.has(name) || name.startsWith('node:'), output: { banner: '#!/usr/bin/env node' } },
  },
});
await chmod(`${root}dist/bin.js`, 0o755);
await cp(`${root}../skill/managed`, `${root}dist/managed`, { recursive: true, errorOnExist: true });
await cp(`${root}../studio/dist`, `${root}dist/studio`, { recursive: true, errorOnExist: true });
await cp(`${root}../../LICENSE`, `${root}LICENSE`);
const licenses = auditRuntime();
await mkdir(`${root}dist/licenses`, { recursive: true });
await writeFile(`${root}dist/licenses/runtime.json`, JSON.stringify(licenses) + '\n');
for (const dependency of licenses.packages) for (const notice of dependency.notices) {
  const destination = `${root}dist/licenses/${notice}`; await mkdir(destination.substring(0, destination.lastIndexOf('/')), { recursive: true }); await cp(`${root}../../${notice}`, destination);
}
