import { isDeepStrictEqual } from 'node:util';
import { ZodError } from 'zod';
import { DesignCanvasError } from './errors.js';
import { getObject } from './object-store.js';
import type { TaskContext } from './paths.js';
import { ArtboardDocumentV1Schema, BriefV1Schema, parseWritableManifest } from './schema.js';
import type { BriefVersion, DesignScope, DesignVersionEntry, DesignVersionSummary, SnapshotV1, TaskManifestV1 } from './schema.js';

const scopeLabels = { canvas: 'Canvas', artboard: 'Artboard', element: 'Element' } satisfies Record<DesignScope, string>;
const versionName = /^(v([1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)) · (Canvas|Artboard|Element) · (\S[\s\S]*)$/;

export function designVersionEntry(snapshot: SnapshotV1): DesignVersionEntry | undefined {
  const name = snapshot.kind === 'manual' ? snapshot.name?.match(versionName) : undefined;
  if (!name) return undefined;
  return {
    snapshotId: snapshot.id, version: name[1]!, title: name[6]!, scope: name[5]!.toLowerCase() as DesignScope,
    capturedTaskRevision: snapshot.taskRevision, createdAt: snapshot.createdAt,
  };
}

export function nextDesignVersion(snapshots: SnapshotV1[], scope: DesignScope): string {
  let previous: { major: bigint; minor: bigint; patch: bigint } | undefined;
  for (const snapshot of snapshots) {
    const name = snapshot.kind === 'manual' ? snapshot.name?.match(versionName) : undefined;
    if (!name) continue;
    const major = BigInt(name[2]!);
    const minor = BigInt(name[3]!);
    const patch = BigInt(name[4]!);
    if (!previous || major > previous.major ||
      (major === previous.major && (minor > previous.minor || (minor === previous.minor && patch > previous.patch)))) {
      previous = { major, minor, patch };
    }
  }
  let version = '1.0.0';
  if (previous) {
    const { major, minor, patch } = previous;
    switch (scope) {
      case 'canvas': version = `${major + 1n}.0.0`; break;
      case 'artboard': version = `${major}.${minor + 1n}.0`; break;
      case 'element': version = `${major}.${minor}.${patch + 1n}`; break;
    }
  }
  return `v${version}`;
}

export function designSnapshotName(snapshots: SnapshotV1[], scope: DesignScope, title: string): string {
  return `${nextDesignVersion(snapshots, scope)} · ${scopeLabels[scope]} · ${title.trim()}`;
}

export function isDesignSnapshotName(name: string): boolean {
  return versionName.test(name);
}

type CanvasState = Pick<TaskManifestV1, 'taskRevision' | 'designVersionBaseId' | 'variants' | 'canvasItems' | 'briefObject' | 'briefTarget'>;
type ArtboardRef = TaskManifestV1['variants'][number]['artboards'][number];

export async function readVersionObject<T>(task: TaskContext, object: string, parse: (value: unknown) => T): Promise<T | undefined> {
  try { return parse(JSON.parse(Buffer.from(await getObject(task, object)).toString())); }
  catch (error) {
    if (error instanceof SyntaxError || error instanceof ZodError) return undefined;
    if (error instanceof DesignCanvasError && ['OBJECT_NOT_FOUND', 'OBJECT_CORRUPT', 'SCHEMA_TOO_NEW'].includes(error.code)) return undefined;
    throw error;
  }
}

export async function readBriefObject(task: TaskContext, object: string) {
  return BriefV1Schema.parse(JSON.parse(Buffer.from(await getObject(task, object)).toString()));
}

export async function readSnapshotManifest(task: TaskContext, snapshot: SnapshotV1): Promise<TaskManifestV1 | undefined> {
  const state = await readVersionObject(task, snapshot.manifestObject, parseWritableManifest);
  return state?.taskId === task.taskId && state.taskRevision === snapshot.taskRevision ? state : undefined;
}

function briefTargetVersion(canvas: CanvasState, snapshots: SnapshotV1[]): BriefVersion | undefined {
  const target = canvas.briefTarget;
  if (!target) return undefined;
  const status = target.version === nextDesignVersion(snapshots, target.scope) ? 'draft' : 'stale';
  return { ...target, status };
}

export async function resolveBriefVersion(
  canvas: CanvasState,
  snapshots: SnapshotV1[],
  readCapture: (snapshot: SnapshotV1) => Promise<TaskManifestV1 | undefined>,
  target = briefTargetVersion(canvas, snapshots),
): Promise<BriefVersion | undefined> {
  if (!canvas.briefObject || target) return target;
  const preferred = snapshots.find(snapshot => snapshot.id === canvas.designVersionBaseId);
  const candidates = snapshots.filter(snapshot => snapshot !== preferred).reverse();
  if (preferred) candidates.unshift(preferred);
  for (const snapshot of candidates) {
    const entry = designVersionEntry(snapshot);
    if (entry && (await readCapture(snapshot))?.briefObject === canvas.briefObject) {
      return { status: 'published', version: entry.version, scope: entry.scope, snapshotId: entry.snapshotId };
    }
  }
  return { status: 'unassigned', version: nextDesignVersion(snapshots, 'canvas'), scope: 'canvas' };
}

async function designArtboard(task: TaskContext, reference: ArtboardRef) {
  const document = await readVersionObject(task, reference.object, value => ArtboardDocumentV1Schema.parse(value));
  if (!document || document.id !== reference.id) return undefined;
  const { taskRevision: _taskRevision, artboardRevision: _artboardRevision, ...design } = document;
  return design;
}

function compareCanvas(task: TaskContext, current: CanvasState) {
  const documents = new Map<string, ReturnType<typeof designArtboard>>();
  const structure = (canvas: CanvasState) => canvas.variants.map(variant => ({
    ...variant, artboards: variant.artboards.map(({ object: _object, ...reference }) => reference),
  }));
  const currentStructure = structure(current);
  const currentArtboards = current.variants.flatMap(variant => variant.artboards);
  return async (captured: CanvasState) => {
    if (!isDeepStrictEqual(current.canvasItems ?? [], captured.canvasItems ?? []) || !isDeepStrictEqual(currentStructure, structure(captured))) return false;
    const capturedArtboards = captured.variants.flatMap(variant => variant.artboards);
    for (const [index, reference] of currentArtboards.entries()) {
      const other = capturedArtboards[index]!;
      if (reference.object === other.object) continue;
      let document = documents.get(reference.object);
      if (!document) {
        document = designArtboard(task, reference);
        documents.set(reference.object, document);
      }
      const [currentDesign, capturedDesign] = await Promise.all([document, designArtboard(task, other)]);
      if (!currentDesign || !capturedDesign) return undefined;
      if (!isDeepStrictEqual(currentDesign, capturedDesign)) return false;
    }
    return true;
  };
}

export async function resolveDesignVersions(task: TaskContext, canvas: CanvasState, snapshots: SnapshotV1[], includeHistory = false): Promise<{
  designVersion: DesignVersionSummary;
  designVersions?: DesignVersionEntry[];
  briefVersion?: BriefVersion;
}> {
  const versions = snapshots.flatMap(snapshot => {
    const entry = designVersionEntry(snapshot);
    return entry ? [{ snapshot, entry }] : [];
  }).reverse();
  const capturedStates = new Map<string, Promise<TaskManifestV1 | undefined>>();
  const readCapture = (snapshot: SnapshotV1) => {
    let captured = capturedStates.get(snapshot.id);
    if (!captured) {
      captured = readSnapshotManifest(task, snapshot);
      capturedStates.set(snapshot.id, captured);
    }
    return captured;
  };
  const candidates = canvas.designVersionBaseId === undefined
    ? versions.filter(({ entry }) => entry.capturedTaskRevision <= canvas.taskRevision)
    : versions.filter(({ entry }) => entry.snapshotId === canvas.designVersionBaseId);
  let base: DesignVersionEntry | undefined;
  let exact = false;
  if (candidates.length) {
    const matchesCanvas = compareCanvas(task, canvas);
    for (const [index, { snapshot, entry }] of candidates.entries()) {
      const captured = await readCapture(snapshot);
      if (!captured) continue;
      const matches = await matchesCanvas(captured);
      if (matches === undefined) continue;
      if (!matches) {
        if (index === 0) base = entry;
        continue;
      }
      base = entry;
      exact = true;
      break;
    }
  }
  let designVersion: DesignVersionSummary = { status: 'unversioned', label: 'Unversioned', version: null, snapshotId: null };
  if (base) {
    const { version, snapshotId, title, scope, capturedTaskRevision } = base;
    designVersion = { status: exact ? 'version' : 'draft', label: exact ? version : `${version} · Draft`, version, snapshotId, title, scope, capturedTaskRevision };
  }
  const briefTarget = briefTargetVersion(canvas, snapshots);
  if (!exact && briefTarget?.status === 'draft') {
    const { version, scope } = briefTarget;
    designVersion = { status: 'draft', label: `${version} · Draft`, version, scope, snapshotId: base?.snapshotId ?? null };
  }
  if (!includeHistory) return { designVersion };
  const designVersions: DesignVersionEntry[] = [];
  for (const { snapshot, entry } of versions) {
    const captured = await readCapture(snapshot);
    const artboards = captured?.variants.reduce((count, variant) => count + variant.artboards.length, 0);
    designVersions.push({ ...entry, ...(artboards === undefined ? {} : { artboards }) });
  }
  const briefVersion = await resolveBriefVersion(canvas, snapshots, readCapture, briefTarget);
  return { designVersion, designVersions, ...(briefVersion ? { briefVersion } : {}) };
}
