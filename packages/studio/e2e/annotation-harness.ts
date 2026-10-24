import { build } from 'vite';
import { resolve } from 'node:path';
import type { Page } from '@playwright/test';
let bundle: Promise<string> | undefined;
export async function installAnnotationHarness(page: Page) {
  bundle ??= (async () => {
    const result = await build({ configFile: false, logLevel: 'silent', define: { 'process.env.NODE_ENV': '"production"' }, build: { write: false, minify: true, target: 'es2023', lib: { entry: resolve('packages/studio/e2e/annotation-app-entry.tsx'), formats: ['es'] } } });
    const output = Array.isArray(result) ? result[0]! : result; if (!('output' in output)) throw new Error('Missing test App bundle');
    const chunk = output.output.find(item => item.type === 'chunk'); if (!chunk) throw new Error('Missing test App entry'); return chunk.code;
  })();
  const body = await bundle;
  await page.route('**/studio-assets/assets/index-*.js', route => route.fulfill({ status: 200, contentType: 'text/javascript', body }));
}
