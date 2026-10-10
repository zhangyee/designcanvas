import { ensureArtboardProjection, getObject, openTask, readTask, validateObjectId, DesignCanvasError } from '@designcanvas/core';
import type { ProjectContext } from '@designcanvas/core';
import { parse } from 'parse5';
import type { DefaultTreeAdapterMap } from 'parse5';
import { parse as parseCss, walk } from 'css-tree';
export function projectionReferencesAsset(projection: string, sha: string): boolean {
  let found = false; const url = `/assets/${sha}`;
  const css = (value: string, context: 'stylesheet' | 'declarationList') => { walk(parseCss(value, { context, parseCustomProperty: true }), node => { if (node.type === 'Url' && node.value === url) found = true; }); };
  const visit = (node: DefaultTreeAdapterMap['node']) => {
    if ('attrs' in node) {
      for (const attr of node.attrs) {
        if (['src', 'href'].includes(attr.name) && attr.value === url) found = true;
        if (attr.name === 'style') css(attr.value, 'declarationList');
      }
      if (node.tagName === 'style') for (const child of node.childNodes) if ('value' in child) css(child.value, 'stylesheet');
    }
    if ('childNodes' in node) node.childNodes.forEach(visit);
  };
  visit(parse(projection)); return found;
}
export async function authorizedAsset(project: ProjectContext, taskId: string, sha: string): Promise<Uint8Array> {
  validateObjectId(sha);
  const task = await readTask(project, taskId);
  for (const artboard of task.variants.flatMap(variant => variant.artboards)) {
    const projection = await ensureArtboardProjection(project, taskId, artboard.id);
    if (projectionReferencesAsset(projection, sha)) return getObject(openTask(project, taskId), sha);
  }
  throw new DesignCanvasError('ASSET_NOT_FOUND', 'Asset is not referenced by the authorized task');
}
export function assetType(bytes: Uint8Array): string {
  const b = Buffer.from(bytes);
  if (b.subarray(0, 8).equals(Buffer.from([137,80,78,71,13,10,26,10]))) return 'image/png';
  if (b[0] === 255 && b[1] === 216 && b[2] === 255) return 'image/jpeg';
  if (/^GIF8[79]a/.test(b.subarray(0, 6).toString())) return 'image/gif';
  if (b.subarray(0, 4).toString() === 'RIFF' && b.subarray(8, 12).toString() === 'WEBP') return 'image/webp';
  if (b.subarray(0, 4).toString() === 'wOF2') return 'font/woff2';
  if (b.subarray(0, 4).toString() === 'wOFF') return 'font/woff';
  return 'application/octet-stream';
}
