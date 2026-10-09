import { expect, it } from 'vitest';
import { ArtboardDocumentV1Schema, BriefV1Schema, PrototypeInteractionV1Schema, SnapshotV1Schema, TaskManifestV1Schema, TransactionV1Schema, parseWritableManifest } from '../src/index.js';

const taskId = 'a0000000-0000-4000-8000-000000000001';
const artboardId = 'a0000000-0000-4000-8000-000000000002';
const nodeId = 'a0000000-0000-4000-8000-000000000003';
const sha = 'a'.repeat(64);
const timestamp = '2026-10-09T00:00:00.000Z';
const manifest = { schemaVersion: 1, taskId, taskRevision: 42, name: 'Checkout redesign', briefObject: sha, nextVariantNumber: 3, variants: [], snapshots: [], updatedAt: timestamp };
const artboard = { schemaVersion: 1, id: artboardId, taskRevision: 42, artboardRevision: 2, name: 'Payment', semanticSlot: 'checkout/payment', width: 1440, height: 900, projectData: { pages: [] }, nodes: [{ id: nodeId, locked: false, hidden: false, semanticRole: 'heading' }], interactions: [] };

it('accepts a complete schemaVersion 1 task manifest', () => {
  expect(TaskManifestV1Schema.parse(manifest).taskRevision).toBe(42);
});
it('rejects a newer schema for writes without attempting a downgrade', () => {
  expect(() => parseWritableManifest({ ...manifest, schemaVersion: 2 })).toThrowError(expect.objectContaining({ code: 'SCHEMA_TOO_NEW' }));
});
it('rejects unsupported old versions and malformed revisions', () => {
  expect(() => parseWritableManifest({ ...manifest, schemaVersion: 0 })).toThrow();
  for (const taskRevision of [-1, 1.5, Number.MAX_SAFE_INTEGER + 1]) expect(TaskManifestV1Schema.safeParse({ ...manifest, taskRevision }).success).toBe(false);
});
it('requires stable UUID node and artboard ids', () => {
  expect(ArtboardDocumentV1Schema.parse(artboard).nodes[0]?.id).toBe(nodeId);
  expect(() => ArtboardDocumentV1Schema.parse({ ...artboard, id: 'header' })).toThrow();
  expect(() => ArtboardDocumentV1Schema.parse({ ...artboard, nodes: [{ ...artboard.nodes[0], id: 'header' }] })).toThrow();
});
it('rejects invalid object references and duplicate stable ids', () => {
  expect(TaskManifestV1Schema.safeParse({ ...manifest, briefObject: '../objects/file' }).success).toBe(false);
  expect(ArtboardDocumentV1Schema.safeParse({ ...artboard, nodes: [artboard.nodes[0], artboard.nodes[0]] }).success).toBe(false);
});
it('preserves JSON GrapesJS data and rejects non-JSON canonical data', () => {
  expect(ArtboardDocumentV1Schema.parse(artboard).projectData).toEqual({ pages: [] });
  expect(ArtboardDocumentV1Schema.safeParse({ ...artboard, projectData: { callback: () => null } }).success).toBe(false);
});
it('requires a complete brief and explicit confirmation boolean', () => {
  const brief = { schemaVersion: 1, goal: 'Reduce payment friction', audience: 'Customers', designType: 'web', target: { width: 1440, height: 900 }, artboards: [{ name: 'Payment', semanticSlot: 'checkout/payment', width: 1440, height: 900 }], designSystem: ['Existing tokens'], assets: ['Local logo'], preserve: ['Header'], mayChange: ['Payment form'], contentAssumptions: ['Card payment'], navigation: [], missingAssets: [], confirmed: false };
  expect(BriefV1Schema.parse(brief).confirmed).toBe(false);
  const { audience: _audience, ...incomplete } = brief;
  expect(BriefV1Schema.safeParse(incomplete).success).toBe(false);
  expect(BriefV1Schema.safeParse({ ...brief, confirmed: 'yes' }).success).toBe(false);
});
it('allows only static click navigation prototype interactions', () => {
  const interaction = { triggerNodeId: nodeId, event: 'click', action: { type: 'navigate', targetArtboardId: artboardId } };
  expect(PrototypeInteractionV1Schema.parse(interaction).action.targetArtboardId).toBe(artboardId);
  expect(PrototypeInteractionV1Schema.safeParse({ ...interaction, action: { type: 'script', body: 'fetch()' } }).success).toBe(false);
});
it('requires transaction base revisions, explicit targets and operation types', () => {
  const transaction = { schemaVersion: 1, taskId, baseTaskRevision: 42, operations: [{ type: 'node.patch', artboardId, nodeId, path: ['style', 'color'], value: '#000' }] };
  expect(TransactionV1Schema.parse(transaction).baseTaskRevision).toBe(42);
  expect(TransactionV1Schema.safeParse({ ...transaction, operations: [{ type: 'unknown' }] }).success).toBe(false);
  expect(TransactionV1Schema.safeParse({ ...transaction, operations: [] }).success).toBe(false);
});
it('retains snapshot source revisions and distinguishes manual snapshots', () => {
  const snapshot = { schemaVersion: 1, id: nodeId, taskRevision: 42, manifestObject: sha, kind: 'manual', name: 'Approved', pinned: true, createdAt: timestamp };
  expect(SnapshotV1Schema.parse(snapshot).taskRevision).toBe(42);
  expect(SnapshotV1Schema.safeParse({ ...snapshot, manifestObject: 'sha256' }).success).toBe(false);
});
it('requires unique variant numbers, ids and task-wide artboard ids', () => {
  const reference = { id: artboardId, name: 'Payment', semanticSlot: 'checkout/payment', object: sha };
  const variant = { id: nodeId, number: 2, name: 'Variant #2', artboards: [reference] };
  expect(TaskManifestV1Schema.parse({ ...manifest, variants: [variant] }).variants[0]?.number).toBe(2);
  expect(TaskManifestV1Schema.safeParse({ ...manifest, variants: [variant, variant] }).success).toBe(false);
  expect(TaskManifestV1Schema.safeParse({ ...manifest, variants: [{ ...variant, artboards: [reference, reference] }] }).success).toBe(false);
  expect(TaskManifestV1Schema.safeParse({ ...manifest, variants: [{ ...variant, number: 3 }] }).success).toBe(false);
});
it('rejects task artboard and automatic snapshot overflow while preserving manual snapshots', () => {
  const ids = Array.from({ length: 31 }, (_, index) => `b0000000-0000-4000-8000-${String(index).padStart(12, '0')}`);
  const references = ids.map(id => ({ id, name: 'Page', semanticSlot: 'page', object: sha }));
  const variant = { id: nodeId, number: 2, name: 'Variant #2', artboards: references };
  expect(TaskManifestV1Schema.safeParse({ ...manifest, variants: [variant] }).success).toBe(false);
  expect(TaskManifestV1Schema.safeParse({ ...manifest, variants: [{ ...variant, artboards: references.slice(0, 30) }] }).success).toBe(true);
  const snapshots = ids.map(id => ({ schemaVersion: 1, id, taskRevision: 42, manifestObject: sha, kind: 'manual', name: 'Saved', pinned: true, createdAt: timestamp }));
  expect(TaskManifestV1Schema.safeParse({ ...manifest, snapshots }).success).toBe(true);
  expect(TaskManifestV1Schema.safeParse({ ...manifest, snapshots: snapshots.slice(0, 21).map(snapshot => ({ ...snapshot, kind: 'automatic', pinned: false })) }).success).toBe(false);
});
it('requires named manual snapshots and rejects unknown annotation storage fields', () => {
  expect(SnapshotV1Schema.safeParse({ schemaVersion: 1, id: nodeId, taskRevision: 42, manifestObject: sha, kind: 'manual', pinned: true, createdAt: timestamp }).success).toBe(false);
  expect(TaskManifestV1Schema.safeParse({ ...manifest, annotationBody: 'User comment' }).success).toBe(false);
});
