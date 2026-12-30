import { isDeepStrictEqual } from 'node:util';
import { openCommentSummary, readComments } from './comments.js';
import { readVersionObject } from './design-versions.js';
import { DesignCanvasError } from './errors.js';
import { getObject } from './object-store.js';
import { openTask } from './paths.js';
import type { ProjectContext } from './project.js';
import { ArtboardDocumentV1Schema, parseWritableManifest, RevisionHistoryV1Schema } from './schema.js';
import type { ArtboardDocumentV1, CommentAnchorV1, JsonValue } from './schema.js';
import { readTask } from './tasks.js';

export type CommentAnchorState = 'current' | 'changed' | 'missing' | 'unverified';

function visitComponents(value: JsonValue | undefined, visit: (id: string, component: JsonValue) => void): void {
  if (Array.isArray(value)) {
    for (const child of value) visitComponents(child, visit);
    return;
  }
  if (!value || typeof value !== 'object') return;
  const attrs = value.attributes;
  if (attrs && typeof attrs === 'object' && !Array.isArray(attrs) && typeof attrs['data-dc-id'] === 'string') {
    visit(attrs['data-dc-id'], value);
  }
  visitComponents(value.components, visit);
}

function indexBoard(board: ArtboardDocumentV1) {
  const components = new Map<string, JsonValue>();
  const pages = board.projectData.pages;
  const page = Array.isArray(pages) && pages.length === 1 ? pages[0] : undefined;
  if (page && typeof page === 'object' && !Array.isArray(page)) {
    visitComponents(page.component, (id, value) => components.set(id, components.has(id) ? null : value));
  }
  const nodes = new Map(board.nodes.map(node => [node.id, node]));
  const interactions = new Map(board.interactions.map(link => [link.triggerNodeId, link]));
  return { board, components, nodes, interactions };
}
type IndexedBoard = ReturnType<typeof indexBoard>;

function checkPatches(anchor: CommentAnchorV1, board: ArtboardDocumentV1, ids: Set<string>, history: { revision: number; paths: string[] }[]): CommentAnchorState {
  const entries = history.filter(e => e.revision > anchor.baseTaskRevision && e.revision <= board.taskRevision);
  if (entries.length !== board.taskRevision - anchor.baseTaskRevision) return 'unverified';
  const boardPath = `artboards/${board.id}`;
  const nodePrefix = `${boardPath}/nodes/`;
  let patches = 0;
  let touched = false;
  for (const [index, entry] of entries.entries()) {
    if (entry.revision !== anchor.baseTaskRevision + index + 1) return 'unverified';
    if (entry.paths.some(path => !path || path === boardPath)) return 'unverified';
    const paths = entry.paths.filter(path => path.startsWith(nodePrefix));
    if (paths.length) patches++;
    if (paths.some(path => ids.has(path.split('/')[3]!))) touched = true;
  }
  if (anchor.baseArtboardRevision + patches !== board.artboardRevision) return 'unverified';
  return touched ? 'changed' : 'current';
}

export async function readCommentList(project: ProjectContext, taskId: string) {
  const sidecar = await readComments(project, taskId);
  const manifest = await readTask(project, taskId);
  const task = openTask(project, taskId);
  const refs = new Map(manifest.variants.flatMap(v => v.artboards.map(ref => [ref.id, ref.object])));
  const boards = new Map<string, IndexedBoard>();
  const captures = new Map<string, ReturnType<typeof parseWritableManifest> | undefined>();
  const snapshots = [...manifest.snapshots].sort((a, b) => a.taskRevision - b.taskRevision);
  const readHistory = (object: string) => readVersionObject(task, object, value => RevisionHistoryV1Schema.parse(value).entries);
  let history: ReturnType<typeof readHistory> | undefined;

  async function check(anchor: CommentAnchorV1): Promise<CommentAnchorState> {
    const { artboardId, nodeId, region, baseTaskRevision, baseArtboardRevision } = anchor;
    const object = refs.get(artboardId);
    if (!object) return 'missing';
    let current = boards.get(object);
    if (!current) {
      const board = ArtboardDocumentV1Schema.parse(JSON.parse(Buffer.from(await getObject(task, object)).toString()));
      if (board.id !== artboardId || board.taskRevision > manifest.taskRevision) throw new DesignCanvasError('INVALID_ARTBOARD', 'Canonical artboard does not match the current manifest');
      current = indexBoard(board);
      boards.set(object, current);
    }
    const { board } = current;
    if (nodeId && (!current.nodes.has(nodeId) || !current.components.has(nodeId))) return 'missing';
    if (nodeId && !current.components.get(nodeId)) return 'unverified';
    if (region && (region.x + region.width > board.width || region.y + region.height > board.height)) return 'missing';
    if (baseTaskRevision > manifest.taskRevision || baseArtboardRevision > board.artboardRevision) return 'unverified';
    if (board.taskRevision <= baseTaskRevision) return baseArtboardRevision === board.artboardRevision ? 'current' : 'unverified';
    if (!nodeId) return 'unverified';

    const snapshot = snapshots.find(s => s.taskRevision >= baseTaskRevision && s.taskRevision < board.taskRevision);
    let prior = current;
    if (snapshot) {
      const key = snapshot.manifestObject;
      if (!captures.has(key)) captures.set(key, await readVersionObject(task, key, parseWritableManifest));
      const saved = captures.get(key);
      if (!saved || saved.taskId !== taskId || saved.taskRevision !== snapshot.taskRevision) return 'unverified';
      const source = saved.variants.flatMap(v => v.artboards).find(b => b.id === artboardId)?.object;
      if (!source) return 'unverified';
      if (!boards.has(source)) {
        const doc = await readVersionObject(task, source, value => ArtboardDocumentV1Schema.parse(value));
        if (!doc || doc.id !== artboardId || doc.taskRevision > saved.taskRevision) return 'unverified';
        boards.set(source, indexBoard(doc));
      }
      prior = boards.get(source)!;
    }
    const component = prior.components.get(nodeId);
    if (!component || !prior.nodes.has(nodeId)) return 'unverified';
    const ids = new Set<string>();
    visitComponents(component, id => ids.add(id));
    if (prior.board.taskRevision > baseTaskRevision) {
      if (!manifest.historyObject) return 'unverified';
      const entries = await (history ??= readHistory(manifest.historyObject));
      const status = checkPatches(anchor, prior.board, ids, entries ?? []);
      if (status !== 'current') return status;
    } else if (prior.board.artboardRevision !== baseArtboardRevision) return 'unverified';
    if (!isDeepStrictEqual(component, current.components.get(nodeId))) return 'changed';
    for (const id of ids) {
      if (!isDeepStrictEqual(prior.nodes.get(id), current.nodes.get(id)) || !isDeepStrictEqual(prior.interactions.get(id), current.interactions.get(id))) return 'changed';
    }
    return 'current';
  }

  const anchorStates: Record<string, CommentAnchorState> = {};
  const staleIds: string[] = [];
  for (const comment of sidecar.comments) {
    const state = await check(comment.anchor);
    anchorStates[comment.id] = state;
    if (state !== 'current') staleIds.push(comment.id);
  }
  return { ...sidecar, ...openCommentSummary(sidecar.comments), taskRevision: manifest.taskRevision, anchorStates, staleIds };
}
