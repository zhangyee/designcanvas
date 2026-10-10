import { createHash } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import * as core from '../../packages/core/src/index.js';
import { assetOperation, png } from './assets.js';

/** Real validated asset/canonical write first; only then inject future metadata. */
export async function futureAssetTask(project: core.ProjectContext, taskId: string, artboard: core.ArtboardDocumentV1, nested = false) {
  const hash = createHash('sha256').update(png).digest('hex');
  await core.applyTransaction(project, { schemaVersion: 1, taskId, baseTaskRevision: 1, operations: [assetOperation() as core.TransactionV1['operations'][number], { type: 'node.patch', artboardId: artboard.id, nodeId: artboard.nodes[0]!.id, path: ['style', 'background-image'], value: `url(/assets/${hash})` }] });
  const task = core.openTask(project, taskId); const manifest = await core.readTask(project, taskId);
  const future = { ...manifest, schemaVersion: 2,
    assets: manifest.assets!.map(asset => ({ ...asset, futureMetadata: { preserve: ['opaque', 42] } })),
    ...(nested ? { futureTopLevel: { preserve: true },
      variants: manifest.variants.map(variant => ({ ...variant, futureMetadata: { preserve: true }, artboards: variant.artboards.map(board => ({ ...board, futureMetadata: { preserve: true } })) })),
      snapshots: manifest.snapshots.map(snapshot => ({ ...snapshot, futureMetadata: { preserve: true } })),
    } : {}),
  };
  const bytes = JSON.stringify(future, null, 3); const path = join(task.root, 'task.json'); await writeFile(path, bytes);
  const projections = await Promise.all(manifest.variants.flatMap(variant => variant.artboards).map(async board => { const path = join(task.root, 'projections', `${board.id}.dc.html`); return { path, bytes: await readFile(path) }; }));
  const objects = await Promise.all([...new Set([hash, ...manifest.variants.flatMap(variant => variant.artboards.map(board => board.object))])].map(async object => ({ object, bytes: await core.getObject(task, object) })));
  return { task, manifest, future, hash, path, bytes, projections, objects };
}
