import { constants } from 'node:fs';
import { access, lstat } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { DesignCanvasError } from '@designcanvas/core';

const distribution = new URL(/* @vite-ignore */ import.meta.url.endsWith('.ts') ? '../dist/' : './', import.meta.url);
export async function packagedAsset(relative: string, development: string[], executable = false): Promise<{ path: string; source: 'packaged' | 'development' }> {
  const check = async (url: URL) => { const path = fileURLToPath(url); const stat = await lstat(path); if (stat.isSymbolicLink() || !(stat.isFile() || stat.isDirectory())) throw new Error('Unsafe packaged asset'); await access(path, executable ? constants.X_OK : constants.R_OK); return path; };
  try { return { path: await check(new URL(relative, distribution)), source: 'packaged' }; } catch { /* Explicit development fallback below. */ }
  if (process.env.DESIGNCANVAS_DEV_ASSETS === '1') for (const candidate of development) {
    try { return { path: await check(new URL(candidate, distribution)), source: 'development' }; } catch { /* Try the next explicit workspace location. */ }
  }
  throw new DesignCanvasError('PACKAGED_ASSET_UNAVAILABLE', 'Required packaged asset is missing; rebuild or reinstall DesignCanvas');
}
export async function nativeHelper(): Promise<{ path: string; source: 'packaged' | 'development' }> {
  if (process.platform !== 'darwin') throw new DesignCanvasError('UNSUPPORTED_PLATFORM', 'Native export requires macOS 14 or newer');
  return packagedAsset('native/designcanvas-exporter', ['../../native-exporter/.build/release/designcanvas-exporter', '../../native-exporter/.build/debug/designcanvas-exporter', '../../native-exporter/.build/out/Products/Release/designcanvas-exporter', '../../native-exporter/.build/out/Products/Debug/designcanvas-exporter'], true).catch(error => { if (error instanceof DesignCanvasError && error.code === 'PACKAGED_ASSET_UNAVAILABLE') throw new DesignCanvasError('EXPORTER_UNAVAILABLE', 'Install a package containing the signed universal exporter or build the development package'); throw error; });
}
export const studioAssets = () => packagedAsset('studio/index.html', ['../../studio/dist/index.html']);
export const managedSkill = () => packagedAsset('managed', ['../../skill/managed']);
