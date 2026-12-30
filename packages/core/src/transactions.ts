import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { DesignCanvasError } from './errors.js';
import { atomicWrite, jsonBytes } from './fsync.js';
import { withTaskLock } from './lock.js';
import { getObject, putObject, putPreparedObject } from './object-store.js';
import { openTask, privateDirectory } from './paths.js';
import type { TaskContext } from './paths.js';
import type { ProjectContext } from './project.js';
import { checkArtboardQuota, checkAssetQuota } from './quotas.js';
import { reachableAssetBytes, validateAssetFile } from './assets.js';
import { assetSinkFactory, disposePreparedAssets, isPreparedAsset, preparedAssetInfo } from './asset-input.js';
import { ASSET_QUOTA_BYTES, MAX_BASE64_CHUNK_BYTES } from './input-limits.js';
import { ArtboardDocumentV1Schema, CanvasItemV1Schema, RevisionHistoryV1Schema, TransactionV1Schema, parseWritableManifest } from './schema.js';
import type { ArtboardDocumentV1, JsonValue, SnapshotV1, TaskManifestV1, TransactionV1 } from './schema.js';
import { readTask } from './tasks.js';
import { projectArtboard } from './projection.js';
import { publishCommit } from './commit-events.js';
import { componentHtml, sanitizeDesignHtml } from './sanitize.js';
import { designSnapshotName, designVersionEntry, isDesignSnapshotName, nextDesignVersion, readBriefObject, resolveDesignVersions } from './design-versions.js';

export interface CommitResult {
  taskId: string;
  revision: number;
  changedArtboards: string[];
  /** Detached creation results captured from the committed manifest while holding the task lock. */
  createdVariants?: TaskManifestV1['variants'];
  importedAssets?: NonNullable<TaskManifestV1['assets']>;
}
export type CommitFault = 'after-object-write' | 'before-manifest-rename' | 'after-manifest-rename';
export interface TransactionOptions {
  failAt?: CommitFault;
  onCommitPhase?: (phase: CommitFault) => void | Promise<void>;
  /** Optional precommit renderer hook. Output must match the safe deterministic core projection. */
  projectArtboard?: (document: ArtboardDocumentV1) => string | Promise<string>;
  /** Keep omitted canvas metadata when a command replaces artboard content from HTML. */
  preserveCanvasMetadataOnReplace?: boolean;
  /** Internal command response capture, detached while the task lock is held.
   * This does not change the public transaction result envelope. */
  captureCommittedManifest?: (manifest: TaskManifestV1) => void;
}
type Operation = TransactionV1['operations'][number];
type History = { revision: number; paths: string[] }[];
const escapePath = (part: string) => part.replaceAll('~', '~0').replaceAll('/', '~1');
const pathOf = (operation: Operation): string => {
  if (operation.type === 'node.patch') return ['artboards', operation.artboardId, 'nodes', operation.nodeId, ...operation.path].map(escapePath).join('/');
  if (operation.type === 'artboard.replace' || operation.type === 'artboard.create') return `artboards/${operation.artboard.id}`;
  if (operation.type === 'artboard.delete') return `artboards/${operation.artboardId}`;
  if (operation.type === 'canvas.item.create') return `canvasItems/${operation.item.id}`;
  if (operation.type === 'canvas.item.delete') return `canvasItems/${operation.itemId}`;
  if (operation.type === 'canvas.item.patch') return ['canvasItems', operation.itemId, ...operation.path].map(escapePath).join('/');
  if (operation.type === 'variant.rename') return `variants/${operation.variantId}/name`;
  // A restore replaces all design state, including canvas items. Empty root intersects every path.
  if (operation.type === 'snapshot.restore') return '';
  return operation.type;
};
const intersects = (one: string, two: string) => one === '' || two === '' || one === two || one.startsWith(`${two}/`) || two.startsWith(`${one}/`);
function conflict(current: TaskManifestV1, operations: Operation[]): never {
  throw new DesignCanvasError('REVISION_CONFLICT', 'Re-read the changed context before retrying', {
    retryable: true,
    details: { currentRevision: current.taskRevision, paths: [...new Set(operations.map(pathOf))], context: { taskId: current.taskId, artboardIds: [...new Set(operations.flatMap(operation => 'artboardId' in operation ? [operation.artboardId] : 'artboard' in operation ? [operation.artboard.id] : []))], ...(operations.some(operation => operation.type.startsWith('canvas.item.')) ? { canvasItemIds: [...new Set(operations.flatMap(operation => operation.type === 'canvas.item.create' ? [operation.item.id] : 'itemId' in operation ? [operation.itemId] : []))] } : {}) } },
  });
}
async function loadHistory(task: TaskContext, current: TaskManifestV1): Promise<History> {
  if (!current.historyObject) return [];
  return RevisionHistoryV1Schema.parse(JSON.parse(Buffer.from(await getObject(task, current.historyObject)).toString())).entries;
}
function validateBase(current: TaskManifestV1, transaction: TransactionV1, history: History): void {
  if (current.taskRevision === transaction.baseTaskRevision) return;
  if (transaction.baseTaskRevision > current.taskRevision || transaction.operations.some(operation => operation.type !== 'node.patch' && operation.type !== 'canvas.item.patch')) conflict(current, transaction.operations);
  const since = history.filter(entry => entry.revision > transaction.baseTaskRevision);
  if (since.length !== current.taskRevision - transaction.baseTaskRevision || since.some((entry, index) => entry.revision !== transaction.baseTaskRevision + index + 1)) conflict(current, transaction.operations);
  const changed = transaction.operations.filter(operation => since.some(entry => entry.paths.some(path => intersects(path, pathOf(operation)))));
  if (changed.length) conflict(current, changed);
}
function object(value: JsonValue | undefined): value is Record<string, JsonValue> { return value !== null && typeof value === 'object' && !Array.isArray(value); }
function findNodes(value: JsonValue, nodeId: string, found: Record<string, JsonValue>[] = []): Record<string, JsonValue>[] {
  if (Array.isArray(value)) { for (const child of value) findNodes(child, nodeId, found); }
  else if (object(value)) {
    const attributes = value.attributes;
    if (value.type !== 'textnode' && object(attributes) && attributes['data-dc-id'] === nodeId) found.push(value);
    if (Array.isArray(value.components)) findNodes(value.components, nodeId, found);
  }
  return found;
}
/** Prove source identity and ancestry once, rather than reprojecting for every link.
 * Random markers cannot be impersonated by raw HTML carrying a public stable ID. */
function survivingSources(root: JsonValue): Set<string> {
  const marked = structuredClone(root);
  const sources = new Map<string, { id: JsonValue | undefined; parent: string | undefined }>();
  const counts = new Map<string, number>();
  const mark = (value: JsonValue, parent: string | undefined) => {
    if (!object(value) || value.type === 'textnode') return;
    const attributes = object(value.attributes) ? value.attributes : {};
    const id = attributes['data-dc-id']; const marker = randomUUID();
    sources.set(marker, { id, parent });
    if (typeof id === 'string') counts.set(id, (counts.get(id) ?? 0) + 1);
    value.attributes = { ...attributes, 'data-dc-id': marker };
    if (Array.isArray(value.components)) for (const child of value.components) mark(child, marker);
  };
  mark(marked, undefined);
  const rendered = sanitizeDesignHtml(componentHtml(marked)); const proven = new Set<string>();
  const visit = (value: JsonValue, parent: string | undefined, ancestorsSurvive: boolean) => {
    if (Array.isArray(value)) { for (const child of value) visit(child, parent, ancestorsSurvive); return; }
    if (!object(value)) return;
    const marker = object(value.attributes) ? value.attributes['data-dc-id'] : undefined;
    const source = typeof marker === 'string' ? sources.get(marker) : undefined;
    const survives = ancestorsSurvive && (!source || source.parent === parent);
    if (source && survives && typeof source.id === 'string' && counts.get(source.id) === 1) proven.add(source.id);
    if (Array.isArray(value.components)) visit(value.components, source ? marker as string : parent, survives);
  };
  visit((rendered.wrapper ?? rendered.components) as JsonValue, undefined, true);
  return proven;
}
function patchNode(document: ArtboardDocumentV1, operation: Extract<Operation, { type: 'node.patch' }>, current: TaskManifestV1): void {
  // Structural edits and identity changes cannot masquerade as replayable property patches.
  if (!['style', 'attributes', 'content', 'locked', 'hidden', 'semanticRole'].includes(operation.path[0]!) || operation.path.some(part => ['__proto__', 'prototype', 'constructor', 'id', 'data-dc-id', 'components'].includes(part))) throw new DesignCanvasError('INVALID_PATCH_PATH', 'Only nonstructural node properties can be patched');
  if ((operation.path[0] === 'attributes' && operation.path.length !== 2) || (operation.path[0] === 'content' && (operation.path.length !== 1 || typeof operation.value !== 'string'))) throw new DesignCanvasError('INVALID_PATCH_PATH', 'Identity and structure cannot be changed through property patches');
  const metadata = document.nodes.find(node => node.id === operation.nodeId);
  if (!metadata) conflict(current, [operation]);
  const pages = document.projectData.pages;
  const page = Array.isArray(pages) && pages.length === 1 ? pages[0] : undefined;
  const root = object(page) ? page.component : undefined;
  if (!root) conflict(current, [operation]);
  const matches = findNodes(root, operation.nodeId);
  // Sanitization may remove nodes (e.g. script/plugin records). Only identities actually
  // present in the rendered tree may be patched, including metadata-only patches.
  const rendered = sanitizeDesignHtml(componentHtml(root));
  const renderedMatches = findNodes((rendered.wrapper ?? rendered.components) as JsonValue, operation.nodeId);
  if (matches.length !== 1 || renderedMatches.length !== 1 || !survivingSources(root).has(operation.nodeId)) conflict(current, [operation]);
  let target: Record<string, JsonValue>;
  if (['locked', 'hidden', 'semanticRole'].includes(operation.path[0]!)) {
    if (operation.path.length !== 1) throw new DesignCanvasError('INVALID_PATCH_PATH', 'Metadata fields are scalar');
    target = metadata as unknown as Record<string, JsonValue>;
  } else {
    target = matches[0]!;
  }
  const nodeTarget = target;
  for (const part of operation.path.slice(0, -1)) {
    const value = target[part];
    if (value === undefined) { const child: Record<string, JsonValue> = {}; target[part] = child; target = child; }
    else if (object(value)) target = value;
    else throw new DesignCanvasError('INVALID_PATCH_PATH', 'Patch traverses a non-object property');
  }
  target[operation.path.at(-1)!] = structuredClone(operation.value);
  if (operation.path[0] === 'style' && operation.path.length === 2 && Array.isArray(nodeTarget.dcStyleOrder)) {
    const property = operation.path[1]!;
    nodeTarget.dcStyleOrder = [...nodeTarget.dcStyleOrder.filter(item => typeof item === 'string' && item !== property), property];
  }
}
function trimSnapshots(snapshots: SnapshotV1[]): SnapshotV1[] {
  let remove = Math.max(0, snapshots.filter(snapshot => snapshot.kind === 'automatic' && !snapshot.pinned).length - 20);
  return snapshots.filter(snapshot => !(snapshot.kind === 'automatic' && !snapshot.pinned && remove-- > 0));
}
async function snapshot(task: TaskContext, current: TaskManifestV1, kind: 'automatic' | 'manual', id: string = randomUUID(), name?: string): Promise<SnapshotV1> {
  // Snapshot bodies contain only the design state. Avoid transitive retention of evicted snapshots.
  const { historyObject: _history, ...body } = current;
  const manifestObject = await putObject(task, jsonBytes({ ...body, snapshots: [] }));
  return { schemaVersion: 1, id, taskRevision: current.taskRevision, manifestObject, kind, pinned: false, createdAt: new Date().toISOString(), ...(name === undefined ? {} : { name }) };
}
export async function applyTransaction(project: ProjectContext, input: TransactionV1, options: TransactionOptions = {}): Promise<CommitResult> {
  let transaction: TransactionV1;
  try { transaction = TransactionV1Schema.parse(input); } catch (error) { await disposePreparedAssets(input); throw error; }
  try {
  // Direct TypeScript callers bypass the streaming parser. Preflight aggregate
  // lengths before creating any sink or decoding a raw chunk.
  let inputBytes = 0;
  for (const operation of transaction.operations) if (operation.type === 'asset.import') {
    if (isPreparedAsset(operation.data)) inputBytes += preparedAssetInfo(operation.data, project).byteLength;
    else for (const chunk of typeof operation.data === 'string' ? [operation.data] : operation.data) {
      if (!chunk.length || chunk.length % 4 || chunk.length > MAX_BASE64_CHUNK_BYTES) throw new DesignCanvasError('INVALID_ASSET_ENCODING', 'Use bounded canonical base64 chunks');
      inputBytes += chunk.length / 4 * 3 - (chunk.endsWith('==') ? 2 : chunk.endsWith('=') ? 1 : 0);
    }
    if (inputBytes > ASSET_QUOTA_BYTES) throw new DesignCanvasError('ASSET_QUOTA_EXCEEDED', 'One transaction can decode at most 500 MB');
  }
  return await withTaskLock(project, transaction.taskId, async () => {
    const task = openTask(project, transaction.taskId);
    const current = await readTask(project, transaction.taskId);
    const history = await loadHistory(task, current);
    validateBase(current, transaction, history);
    const revision = current.taskRevision + 1;
    if (!Number.isSafeInteger(revision)) throw new DesignCanvasError('REVISION_EXHAUSTED', 'Task revision capacity reached');
    if (current.designVersionBaseId === undefined && current.snapshots.some(designVersionEntry)) {
      const { designVersion } = await resolveDesignVersions(task, current, current.snapshots);
      if (designVersion.snapshotId !== null) current.designVersionBaseId = designVersion.snapshotId;
    }
    let next = structuredClone(current);
    const documents = new Map<string, ArtboardDocumentV1>();
    const changed = new Set<string>();
    const structural = new Set<string>();
    const importedAssets: NonNullable<TaskManifestV1['assets']> = [];
    let factory: Awaited<ReturnType<typeof assetSinkFactory>> | undefined;
    const refs = () => next.variants.flatMap(variant => variant.artboards);
    const numberArtboards = () => {
      next.artboardNumbers ??= {};
      let maximum = Math.max(0, ...Object.values(next.artboardNumbers));
      for (const ref of refs()) if (next.artboardNumbers[ref.id] === undefined) next.artboardNumbers[ref.id] = ++maximum;
    };
    // Backfill legacy manifests only inside this locked canonical transaction.
    numberArtboards();
    const load = async (id: string): Promise<ArtboardDocumentV1> => {
      const cached = documents.get(id);
      if (cached) return cached;
      const ref = refs().find(reference => reference.id === id);
      if (!ref) conflict(current, transaction.operations);
      const document = ArtboardDocumentV1Schema.parse(JSON.parse(Buffer.from(await getObject(task, ref.object)).toString()));
      if (document.id !== id) throw new DesignCanvasError('INVALID_ARTBOARD', 'Artboard identity does not match its reference');
      documents.set(id, document);
      return document;
    };
    const add = (variantId: string, document: ArtboardDocumentV1) => {
      const variant = next.variants.find(candidate => candidate.id === variantId);
      if (!variant) throw new DesignCanvasError('VARIANT_NOT_FOUND', 'Variant does not exist');
      if (refs().some(reference => reference.id === document.id)) throw new DesignCanvasError('DUPLICATE_ARTBOARD', 'Artboard already exists');
      variant.artboards.push({ id: document.id, name: document.name, semanticSlot: document.semanticSlot, object: '0'.repeat(64) });
      numberArtboards();
      documents.set(document.id, { ...structuredClone(document), artboardRevision: 0 });
      changed.add(document.id); structural.add(document.id);
    };
    const assertNoInboundLinks = async (targets: Set<string>) => {
      const links: { artboardId: string; triggerNodeId: string }[] = [];
      for (const ref of refs()) {
        if (targets.has(ref.id)) continue;
        for (const interaction of (await load(ref.id)).interactions) if (targets.has(interaction.action.targetArtboardId)) links.push({ artboardId: ref.id, triggerNodeId: interaction.triggerNodeId });
      }
      links.sort((a, b) => a.artboardId.localeCompare(b.artboardId) || a.triggerNodeId.localeCompare(b.triggerNodeId));
      if (links.length) throw new DesignCanvasError('ARTBOARD_HAS_INBOUND_LINKS', 'Resolve inbound navigation links before deleting their targets', { details: { links } });
    };
    let automatic = transaction.operations.some(operation => ['artboard.replace', 'artboard.delete', 'variant.create', 'variant.delete', 'snapshot.restore'].includes(operation.type));
    if (transaction.operations.some(operation => operation.type === 'snapshot.restore') && transaction.operations.length !== 1) throw new DesignCanvasError('INVALID_TRANSACTION', 'Snapshot restore must be a standalone transaction');
    if (transaction.operations.length !== 1 && transaction.operations.some(operation => operation.type === 'snapshot.create' && operation.designScope !== undefined)) {
      throw new DesignCanvasError('INVALID_TRANSACTION', 'Save the design before creating a design version in its own transaction');
    }
    for (const operation of transaction.operations) {
      switch (operation.type) {
        case 'canvas.item.create': {
          if (next.canvasItems?.some(item => item.id === operation.item.id)) throw new DesignCanvasError('DUPLICATE_CANVAS_ITEM', 'Canvas item already exists');
          const index = operation.index ?? next.canvasItems?.length ?? 0;
          if (index > (next.canvasItems?.length ?? 0)) throw new DesignCanvasError('INVALID_CANVAS_ITEM_INDEX', 'Canvas item insertion index exceeds the collection length');
          next.canvasItems ??= [];
          next.canvasItems.splice(index, 0, structuredClone(operation.item));
          break;
        }
        case 'canvas.item.patch': {
          const item = next.canvasItems?.find(item => item.id === operation.itemId);
          if (!item) throw new DesignCanvasError('CANVAS_ITEM_NOT_FOUND', 'Canvas item does not exist');
          const [field, property] = operation.path;
          const scalar = operation.path.length === 1 && ['x', 'y', 'width', 'text'].includes(field!);
          const style = operation.path.length === 2 && field === 'style' && ['fontSize', 'fontWeight', 'color', 'lineHeight', 'backgroundColor', 'rotation', 'paddingX', 'paddingY'].includes(property!);
          if (!scalar && !style) throw new DesignCanvasError('INVALID_PATCH_PATH', 'Only canvas geometry, text and safe scalar display properties can be patched');
          const target = (style ? item.style : item) as unknown as Record<string, JsonValue>;
          target[(style ? property : field)!] = structuredClone(operation.value);
          CanvasItemV1Schema.parse(item);
          break;
        }
        case 'canvas.item.delete': {
          if (!next.canvasItems?.some(item => item.id === operation.itemId)) throw new DesignCanvasError('CANVAS_ITEM_NOT_FOUND', 'Canvas item does not exist');
          next.canvasItems = next.canvasItems.filter(item => item.id !== operation.itemId);
          break;
        }
        case 'asset.import': {
          if (!isPreparedAsset(operation.data)) {
            factory ??= await assetSinkFactory(project); const sink = factory();
            try { for (const data of typeof operation.data === 'string' ? [operation.data] : operation.data) sink.append(data); operation.data = sink.finish(); } catch (error) { await sink.dispose(); throw error; }
          }
          const info = preparedAssetInfo(operation.data, project);
          await validateAssetFile(info.file, operation.mediaType);
          const object = await putPreparedObject(task, operation.data);
          const reference = { object, mediaType: operation.mediaType, byteLength: info.byteLength };
          next.assets ??= []; if (!next.assets.some(asset => asset.object === object)) next.assets.push(reference);
          importedAssets.push(reference); break;
        }
        case 'asset.release':
          next.assets = (next.assets ?? []).filter(asset => asset.object !== operation.object); break;
        case 'task.rename':
          if (!operation.name.trim()) throw new DesignCanvasError('INVALID_TASK_NAME', 'Task name must not be empty');
          next.name = operation.name; break;
        case 'brief.set': {
          const target = next.briefTarget;
          const scope = operation.designScope ?? target?.scope;
          if (scope && !operation.brief.confirmed) {
            next.briefTarget = { scope, version: nextDesignVersion(next.snapshots, scope), reviewId: randomUUID() };
          } else if (scope || operation.briefReviewId) {
            if (!target || operation.briefReviewId !== target.reviewId || scope !== target.scope || !next.briefObject) {
              throw new DesignCanvasError('BRIEF_REVIEW_CONFLICT', 'Show the current brief and obtain confirmation for that review');
            }
            if (target.version !== nextDesignVersion(next.snapshots, target.scope)) {
              throw new DesignCanvasError('BRIEF_VERSION_CONFLICT', 'Save and review the brief for the next available version');
            }
            const saved = await readBriefObject(task, next.briefObject);
            if (!isDeepStrictEqual(operation.brief, { ...saved, confirmed: true })) {
              throw new DesignCanvasError('BRIEF_REVIEW_CONFLICT', 'Changes to the brief require a new review');
            }
          }
          next.briefObject = await putObject(task, jsonBytes(operation.brief));
          break;
        }
        case 'variant.create': {
          if (next.variants.some(variant => variant.id === operation.variantId)) throw new DesignCanvasError('DUPLICATE_VARIANT', 'Variant already exists');
          const number = next.nextVariantNumber++;
          next.variants.push({ id: operation.variantId, number, name: operation.name ?? `Variant #${number}`, artboards: [] });
          for (const document of operation.artboards) add(operation.variantId, document);
          break;
        }
        case 'variant.delete': {
          const variant = next.variants.find(candidate => candidate.id === operation.variantId);
          if (!variant) throw new DesignCanvasError('VARIANT_NOT_FOUND', 'Variant does not exist');
          await assertNoInboundLinks(new Set(variant.artboards.map(board => board.id)));
          for (const ref of variant.artboards) { documents.delete(ref.id); changed.add(ref.id); structural.add(ref.id); }
          next.variants = next.variants.filter(candidate => candidate.id !== variant.id);
          break;
        }
        case 'variant.rename': {
          if (!operation.name.trim()) throw new DesignCanvasError('INVALID_VARIANT_NAME', 'Variant name must not be empty');
          const variant = next.variants.find(candidate => candidate.id === operation.variantId);
          if (!variant) throw new DesignCanvasError('VARIANT_NOT_FOUND', 'Variant does not exist');
          variant.name = operation.name;
          break;
        }
        case 'artboard.create': add(operation.variantId, operation.artboard); break;
        case 'artboard.reorder': {
          const variant = next.variants.find(candidate => candidate.id === operation.variantId);
          if (!variant || operation.artboardIds.length !== variant.artboards.length || new Set(operation.artboardIds).size !== variant.artboards.length || operation.artboardIds.some(id => !variant.artboards.some(board => board.id === id))) throw new DesignCanvasError('INVALID_ARTBOARD_ORDER', 'Artboard order must be an exact permutation of the variant');
          variant.artboards = operation.artboardIds.map(id => variant.artboards.find(board => board.id === id)!);
          automatic ||= variant.artboards.length > 1;
          break;
        }
        case 'node.patch': {
          const document = await load(operation.artboardId);
          patchNode(document, operation, current);
          changed.add(document.id); break;
        }
        case 'artboard.replace': {
          const previous = await load(operation.artboard.id);
          const replacement = structuredClone(operation.artboard);
          if (options.preserveCanvasMetadataOnReplace) {
            const canvas = replacement.projectData.dcCanvas;
            const previousCanvas = previous.projectData.dcCanvas;
            if (canvas === undefined && previousCanvas !== undefined) replacement.projectData.dcCanvas = structuredClone(previousCanvas);
            else if (object(canvas) && object(previousCanvas)) replacement.projectData.dcCanvas = { ...structuredClone(previousCanvas), ...canvas };
          }
          documents.set(replacement.id, { ...replacement, artboardRevision: previous.artboardRevision });
          changed.add(operation.artboard.id); structural.add(operation.artboard.id); break;
        }
        case 'artboard.delete': {
          await load(operation.artboardId);
          await assertNoInboundLinks(new Set([operation.artboardId]));
          for (const variant of next.variants) variant.artboards = variant.artboards.filter(reference => reference.id !== operation.artboardId);
          documents.delete(operation.artboardId);
          changed.add(operation.artboardId); structural.add(operation.artboardId); break;
        }
        case 'snapshot.create': {
          const name = operation.designScope ? designSnapshotName(next.snapshots, operation.designScope, operation.name) : operation.name;
          let capture = current;
          if (operation.briefReviewId || (next.briefTarget && isDesignSnapshotName(name))) {
            const target = current.briefTarget;
            if (transaction.operations.length !== 1 || !target || operation.designScope !== target.scope ||
              target.version !== nextDesignVersion(current.snapshots, target.scope)) {
              throw new DesignCanvasError('BRIEF_VERSION_CONFLICT', 'Save the planned design version with its reviewed scope in a separate transaction');
            }
            if (operation.briefReviewId !== target.reviewId) {
              throw new DesignCanvasError('BRIEF_REVIEW_CONFLICT', 'Save this version with the review ID of the confirmed brief');
            }
            if (!current.briefObject || !(await readBriefObject(task, current.briefObject)).confirmed) {
              throw new DesignCanvasError('BRIEF_NOT_CONFIRMED', 'Confirm the brief before saving its design version');
            }
            const { briefTarget: _briefTarget, ...published } = current;
            capture = published;
            delete next.briefTarget;
          }
          const saved = await snapshot(task, capture, 'manual', operation.snapshotId, name);
          next.snapshots.push(saved);
          if (designVersionEntry(saved)) next.designVersionBaseId = saved.id;
          break;
        }
        case 'snapshot.pin': {
          const target = next.snapshots.find(candidate => candidate.id === operation.snapshotId);
          if (!target) throw new DesignCanvasError('SNAPSHOT_NOT_FOUND', 'Snapshot does not exist');
          target.pinned = operation.pinned; break;
        }
        case 'snapshot.restore': {
          const target = current.snapshots.find(candidate => candidate.id === operation.snapshotId);
          if (!target) throw new DesignCanvasError('SNAPSHOT_NOT_FOUND', 'Snapshot does not exist');
          const restored = parseWritableManifest(JSON.parse(Buffer.from(await getObject(task, target.manifestObject)).toString()));
          if (restored.taskId !== current.taskId) throw new DesignCanvasError('INVALID_SNAPSHOT', 'Snapshot belongs to a different task');
          for (const reference of refs()) changed.add(reference.id);
          next = { ...restored, artboardNumbers: { ...restored.artboardNumbers, ...next.artboardNumbers }, nextVariantNumber: Math.max(current.nextVariantNumber, restored.nextVariantNumber), snapshots: next.snapshots };
          if (designVersionEntry(target)) next.designVersionBaseId = target.id;
          else if (next.designVersionBaseId === undefined && current.snapshots.some(designVersionEntry)) {
            const { designVersion } = await resolveDesignVersions(task, restored, current.snapshots);
            next.designVersionBaseId = designVersion.snapshotId;
          }
          numberArtboards();
          for (const reference of refs()) {
            const restoredDocument = await load(reference.id);
            const oldRef = current.variants.flatMap(variant => variant.artboards).find(candidate => candidate.id === reference.id);
            if (oldRef) {
              const oldDocument = ArtboardDocumentV1Schema.parse(JSON.parse(Buffer.from(await getObject(task, oldRef.object)).toString()));
              restoredDocument.artboardRevision = Math.max(oldDocument.artboardRevision, restoredDocument.artboardRevision);
            }
            changed.add(reference.id);
          }
          break;
        }
      }
    }
    checkArtboardQuota(next);
    automatic ||= changed.size > 1;
    // Refuse dangling prototype links; a later explicit interaction transaction can resolve them.
    const ids = new Set(refs().map(reference => reference.id));
    for (const ref of refs()) {
      const document = await load(ref.id);
      const triggers = new Set<string>();
      const metadataIds = new Set(document.nodes.map(node => node.id));
      const pages = document.projectData.pages;
      const page = Array.isArray(pages) && pages.length === 1 ? pages[0] : undefined;
      const root = object(page) ? page.component : undefined;
      const surviving = document.interactions.length && root ? survivingSources(root) : new Set<string>();
      for (const interaction of document.interactions) {
        if (!metadataIds.has(interaction.triggerNodeId) || !surviving.has(interaction.triggerNodeId)) throw new DesignCanvasError('INVALID_INTERACTION_TRIGGER', 'Navigation trigger does not exist in the rendered artboard', { details: { artboardId: document.id, triggerNodeId: interaction.triggerNodeId } });
        if (triggers.has(interaction.triggerNodeId)) throw new DesignCanvasError('DUPLICATE_INTERACTION', 'A node can have only one click action');
        triggers.add(interaction.triggerNodeId);
      }
      const dangling = document.interactions.filter(interaction => !ids.has(interaction.action.targetArtboardId));
      if (dangling.length) throw new DesignCanvasError('DANGLING_INTERACTIONS', 'Resolve navigation links before deleting the target', { details: { artboardId: document.id, targetArtboardIds: dangling.map(interaction => interaction.action.targetArtboardId) } });
    }
    if (automatic) next.snapshots.push(await snapshot(task, current, 'automatic'));
    next.snapshots = trimSnapshots(next.snapshots);
    checkAssetQuota(await reachableAssetBytes(task, next, documents), 0);
    for (const id of changed) {
      const ref = refs().find(reference => reference.id === id);
      if (!ref) continue;
      const document = ArtboardDocumentV1Schema.parse({ ...documents.get(id), taskRevision: revision, artboardRevision: documents.get(id)!.artboardRevision + 1 });
      ref.object = await putObject(task, jsonBytes(document));
      ref.name = document.name; ref.semanticSlot = document.semanticSlot;
      const projection = projectArtboard(document);
      if (options.projectArtboard && await options.projectArtboard(document) !== projection) throw new DesignCanvasError('INVALID_PROJECTION', 'Projection hook must return the sanitized deterministic canonical projection');
      await privateDirectory(project, join(task.root, 'projections'));
      await atomicWrite(project, join(task.root, 'projections', `${id}.dc.html`), Buffer.from(projection));
    }
    const paths = [...new Set([...transaction.operations.map(pathOf), ...[...structural].map(id => `artboards/${id}`)])];
    next.historyObject = await putObject(task, jsonBytes({ schemaVersion: 1, entries: [...history, { revision, paths }].slice(-100) }));
    next.taskRevision = revision;
    next.updatedAt = new Date().toISOString();
    next = parseWritableManifest(next);
    const createdIds = new Set(transaction.operations.flatMap(operation => operation.type === 'variant.create' ? [operation.variantId] : []));
    const result: CommitResult = {
      taskId: transaction.taskId, revision, changedArtboards: [...changed],
      ...(createdIds.size === 0 ? {} : { createdVariants: structuredClone(next.variants.filter(variant => createdIds.has(variant.id))) }),
      ...(importedAssets.length ? { importedAssets: structuredClone(importedAssets) } : {}),
    };
    const fail = async (point: CommitFault) => {
      await options.onCommitPhase?.(point);
      if (options.failAt === point) throw new DesignCanvasError('INJECTED_FAILURE', `Injected failure at ${point}`);
    };
    await fail('after-object-write');
    await atomicWrite(project, join(task.root, 'task.json'), jsonBytes(next), () => fail('before-manifest-rename'));
    publishCommit(project, { taskId: result.taskId, revision, changedArtboards: result.changedArtboards });
    await fail('after-manifest-rename');
    options.captureCommittedManifest?.(structuredClone(next));
    return result;
  }); } finally { await disposePreparedAssets(transaction); }
}
