import { execFileSync } from 'node:child_process';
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
execFileSync('/bin/bash', [`${root}../../scripts/build-webkit-capture.sh`, `${root}dist/designcanvas-webkit-capture`], { stdio: 'inherit' });
// Build independently and inline dynamic imports: helper must never overwrite CLI
// inventory or share execution chunks with the CLI build.
await build({
  configFile: false, root, logLevel: 'warn', plugins: [runtimeInventoryPlugin(undefined, 'bootstrap-runtime-modules.json')],
  build: {
    target: 'node22', outDir: 'dist', emptyOutDir: false, minify: false,
    lib: { entry: `${root}src/bootstrap.ts`, formats: ['es'], fileName: () => 'bootstrap.mjs' },
    rollupOptions: { external: name => builtins.has(name) || name.startsWith('node:'), output: { codeSplitting: false } },
  },
});

await cp(`${root}../../skills/design`, `${root}dist/managed`, {
  recursive: true, errorOnExist: true,
  filter: source => !source.endsWith('/scripts/npm-runtime'),
});
await cp(`${root}../studio/dist`, `${root}dist/studio`, { recursive: true, errorOnExist: true });
await cp(`${root}../../LICENSE`, `${root}LICENSE`);
const licenses = auditRuntime();
await mkdir(`${root}dist/licenses`, { recursive: true });
await writeFile(`${root}dist/licenses/runtime.json`, JSON.stringify(licenses) + '\n');
for (const dependency of licenses.packages) for (const notice of dependency.notices) {
  const destination = `${root}dist/licenses/${notice}`; await mkdir(destination.substring(0, destination.lastIndexOf('/')), { recursive: true }); await cp(`${root}../../${notice}`, destination);
}

// Distribution tools are build tooling, outside the published runtime tree.
await build({
  configFile: false, root, logLevel: 'warn',
  build: {
    target: 'node22', outDir: '../../dist/distribution', emptyOutDir: true, minify: false,
    lib: { entry: `${root}src/distribution/skill-bundle.ts`, formats: ['es'], fileName: () => 'skill-bundle.mjs' },
    rollupOptions: { external: name => builtins.has(name) || name.startsWith('node:') },
  },
});
const { sealRuntime } = await import('../../dist/distribution/skill-bundle.mjs');
const sourceRoot = fileURLToPath(new URL('../..', import.meta.url));
const buildKind = process.env.DESIGNCANVAS_BUILD_KIND ?? 'development';
await sealRuntime({ runtimeRoot: root, sourceRoot, identity: {
  sourceRevision: execFileSync('git', ['rev-parse', 'HEAD'], { cwd: sourceRoot, encoding: 'utf8' }).trim(), buildKind,
} });
