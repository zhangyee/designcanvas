import { z } from 'zod';
import { DesignCanvasError } from './errors.js';
import { isPreparedAsset } from './asset-input.js';
import type { PreparedAsset } from './asset-input.js';
import { MAX_BASE64_CHUNK_BYTES } from './input-limits.js';

export type JsonValue = null | boolean | number | string | JsonValue[] | { [key: string]: JsonValue };
export const JsonValueSchema: z.ZodType<JsonValue> = z.lazy(() => z.union([
  z.null(), z.boolean(), z.number().finite(), z.string(), z.array(JsonValueSchema), z.record(JsonValueSchema),
]));
export const UuidSchema = z.string().uuid();
export const Sha256Schema = z.string().regex(/^[a-f0-9]{64}$/);
export const DesignScopeSchema = z.enum(['canvas', 'artboard', 'element']);
const BriefTargetSchema = z.object({
  version: z.string().regex(/^v[1-9]\d*\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)$/),
  scope: DesignScopeSchema,
  reviewId: UuidSchema,
}).strict();
const revision = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER);
const text = z.string().min(1);
const size = z.number().finite().positive();
const timestamp = z.string().datetime();
const version = z.literal(1);

export const CommentAnchorV1Schema = z.object({
  artboardId: UuidSchema,
  nodeId: UuidSchema.optional(),
  region: z.object({
    x: z.number().finite().nonnegative(), y: z.number().finite().nonnegative(),
    width: z.number().finite().nonnegative(), height: z.number().finite().nonnegative(),
  }).strict().optional(),
  baseTaskRevision: revision,
  baseArtboardRevision: revision,
}).strict();
export const CommentV1Schema = z.object({
  id: UuidSchema, anchor: CommentAnchorV1Schema, body: z.string().min(1).max(4096),
  status: z.enum(['open', 'resolved']), createdAt: timestamp, updatedAt: timestamp,
  resolvedAt: timestamp.optional(), resolvedBy: z.enum(['user', 'agent']).optional(),
}).strict().superRefine((comment, context) => {
  if (comment.status === 'resolved' ? comment.resolvedAt === undefined || comment.resolvedBy === undefined : comment.resolvedAt !== undefined || comment.resolvedBy !== undefined) {
    context.addIssue({ code: z.ZodIssueCode.custom, message: 'Comment resolution metadata must match its status' });
  }
});
export const CommentSidecarV1Schema = z.object({
  schemaVersion: version, taskId: UuidSchema, revision, comments: z.array(CommentV1Schema),
}).strict().superRefine((sidecar, context) => {
  if (new Set(sidecar.comments.map(comment => comment.id)).size !== sidecar.comments.length) {
    context.addIssue({ code: z.ZodIssueCode.custom, message: 'Comment IDs must be unique' });
  }
});
export type CommentAnchorV1 = z.infer<typeof CommentAnchorV1Schema>;
export type CommentV1 = z.infer<typeof CommentV1Schema>;
export type CommentSidecarV1 = z.infer<typeof CommentSidecarV1Schema>;

export const PrototypeInteractionV1Schema = z.object({
  triggerNodeId: UuidSchema,
  event: z.literal('click'),
  action: z.object({ type: z.literal('navigate'), targetArtboardId: UuidSchema }).strict(),
}).strict();

export const NodeMetadataV1Schema = z.object({
  id: UuidSchema,
  locked: z.boolean(),
  hidden: z.boolean(),
  semanticRole: text.optional(),
}).strict();

export const ArtboardDocumentV1Schema = z.object({
  schemaVersion: version,
  id: UuidSchema,
  taskRevision: revision,
  artboardRevision: revision,
  name: text,
  semanticSlot: text,
  width: size,
  height: size,
  projectData: z.record(JsonValueSchema),
  nodes: z.array(NodeMetadataV1Schema).max(3000),
  interactions: z.array(PrototypeInteractionV1Schema),
}).strict().superRefine((document, context) => {
  if (new Set(document.nodes.map(node => node.id)).size !== document.nodes.length) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ['nodes'], message: 'Node IDs must be unique' });
  }
});

export const SnapshotV1Schema = z.object({
  schemaVersion: version,
  id: UuidSchema,
  taskRevision: revision,
  manifestObject: Sha256Schema,
  kind: z.enum(['automatic', 'manual']),
  name: text.optional(),
  pinned: z.boolean(),
  createdAt: timestamp,
}).strict().superRefine((snapshot, context) => {
  if (snapshot.kind === 'manual' && snapshot.name === undefined) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ['name'], message: 'Manual snapshots require a name' });
  }
});

export const ArtboardReferenceV1Schema = z.object({
  id: UuidSchema, name: text, semanticSlot: text, object: Sha256Schema,
}).strict();
export const VariantV1Schema = z.object({
  id: UuidSchema,
  number: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
  name: text,
  artboards: z.array(ArtboardReferenceV1Schema),
}).strict();
export const AssetMediaTypeV1Schema = z.enum(['image/png', 'image/jpeg', 'image/gif', 'image/webp', 'font/woff', 'font/woff2']);
export const AssetReferenceV1Schema = z.object({ object: Sha256Schema, mediaType: AssetMediaTypeV1Schema, byteLength: z.number().int().positive().max(500_000_000) }).strict();
/** Passive display values only. Never accept CSS declarations, URLs, HTML or DOM identities here. */
export const CanvasItemStyleV1Schema = z.object({
  fontSize: size,
  fontWeight: z.enum(['normal', 'bold']),
  color: z.string().regex(/^#[a-fA-F0-9]{6}$/),
  lineHeight: size,
  backgroundColor: z.string().regex(/^#[a-fA-F0-9]{6}$/).optional(),
  rotation: z.number().finite().optional(),
  paddingX: z.number().finite().nonnegative().optional(),
  paddingY: z.number().finite().nonnegative().optional(),
}).strict();
export const CanvasItemV1Schema = z.object({
  id: UuidSchema, type: z.enum(['text', 'note']),
  x: z.number().finite(), y: z.number().finite(), width: size,
  // Stored verbatim, including whitespace and markup-looking text; render as text, never HTML.
  text: z.string(), style: CanvasItemStyleV1Schema,
}).strict();
export type CanvasItemV1 = z.infer<typeof CanvasItemV1Schema>;
export const TaskManifestV1Schema = z.object({
  schemaVersion: version,
  taskId: UuidSchema,
  taskRevision: revision,
  name: text,
  briefObject: Sha256Schema.nullable(),
  briefTarget: BriefTargetSchema.optional(),
  historyObject: Sha256Schema.optional(),
  assets: z.array(AssetReferenceV1Schema).optional(),
  // Optional V1 extension. Old strict clients must reject these manifests, never strip/write them.
  canvasItems: z.array(CanvasItemV1Schema).optional(),
  designVersionBaseId: UuidSchema.nullable().optional(),
  nextVariantNumber: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
  artboardNumbers: z.record(UuidSchema, z.number().int().positive().max(Number.MAX_SAFE_INTEGER)).optional(),
  variants: z.array(VariantV1Schema),
  snapshots: z.array(SnapshotV1Schema),
  updatedAt: timestamp,
}).strict().superRefine((manifest, context) => {
  const artboards = manifest.variants.flatMap(variant => variant.artboards);
  const unique = (values: (string | number)[], path: string[]) => {
    if (new Set(values).size !== values.length) {
      context.addIssue({ code: z.ZodIssueCode.custom, path, message: 'Stable identities must be unique' });
    }
  };
  unique(manifest.variants.map(variant => variant.id), ['variants']);
  unique(manifest.variants.map(variant => variant.number), ['variants']);
  unique(artboards.map(artboard => artboard.id), ['variants']);
  if (manifest.artboardNumbers) {
    unique(Object.values(manifest.artboardNumbers), ['artboardNumbers']);
    if (artboards.some(artboard => manifest.artboardNumbers![artboard.id] === undefined)) context.addIssue({ code: z.ZodIssueCode.custom, path: ['artboardNumbers'], message: 'Every active artboard requires a stable number' });
  }
  unique(manifest.snapshots.map(snapshot => snapshot.id), ['snapshots']);
  unique((manifest.assets ?? []).map(asset => asset.object), ['assets']);
  if (manifest.briefTarget && !manifest.briefObject) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ['briefTarget'], message: 'A brief target requires a saved brief' });
  }
  unique((manifest.canvasItems ?? []).map(item => item.id), ['canvasItems']);
  if (manifest.variants.some(variant => variant.number >= manifest.nextVariantNumber)) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ['nextVariantNumber'], message: 'Next variant number must exceed existing numbers' });
  }
  if (artboards.length > 30) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ['variants'], message: 'A task supports at most 30 artboards' });
  }
  if (manifest.snapshots.filter(snapshot => snapshot.kind === 'automatic' && !snapshot.pinned).length > 20) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ['snapshots'], message: 'Retain at most 20 unpinned automatic snapshots' });
  }
});

export const BriefV1Schema = z.object({
  schemaVersion: version,
  goal: text,
  audience: text,
  designType: text,
  target: z.object({ width: size, height: size, device: text.optional() }).strict(),
  artboards: z.array(z.object({ name: text, semanticSlot: text, width: size, height: size }).strict()).min(1).max(30),
  designSystem: z.array(text),
  assets: z.array(text),
  preserve: z.array(text),
  mayChange: z.array(text),
  contentAssumptions: z.array(text),
  navigation: z.array(z.object({ from: text, to: text }).strict()),
  missingAssets: z.array(z.object({ purpose: text, handling: z.enum(['pending', 'network-search', 'imagegen', 'placeholder']) }).strict()),
  confirmed: z.boolean(),
}).strict();

export const TransactionOperationV1Schema = z.union([z.object({
  type: z.literal('node.patch'),
  artboardId: UuidSchema,
  nodeId: UuidSchema,
  path: z.array(text).min(1),
  value: JsonValueSchema,
}).strict(),
  z.object({ type: z.literal('canvas.item.create'), item: CanvasItemV1Schema, index: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER).optional() }).strict(),
  z.object({ type: z.literal('canvas.item.patch'), itemId: UuidSchema, path: z.array(text).min(1), value: JsonValueSchema }).strict(),
  z.object({ type: z.literal('canvas.item.delete'), itemId: UuidSchema }).strict(),
  z.object({ type: z.literal('asset.import'), encoding: z.literal('base64'), mediaType: AssetMediaTypeV1Schema, data: z.union([z.custom<PreparedAsset>(isPreparedAsset), z.string().min(1).max(MAX_BASE64_CHUNK_BYTES), z.array(z.string().min(1).max(MAX_BASE64_CHUNK_BYTES)).min(1).max(500_000_000)]) }).strict(),
  z.object({ type: z.literal('asset.release'), object: Sha256Schema }).strict(),
  z.object({ type: z.literal('task.rename'), name: text }).strict(),
  z.object({ type: z.literal('brief.set'), brief: BriefV1Schema, designScope: DesignScopeSchema.optional(), briefReviewId: UuidSchema.optional() }).strict(),
  z.object({ type: z.literal('variant.create'), variantId: UuidSchema, name: text.optional(), artboards: z.array(ArtboardDocumentV1Schema) }).strict(),
  z.object({ type: z.literal('variant.rename'), variantId: UuidSchema, name: text }).strict(),
  z.object({ type: z.literal('variant.delete'), variantId: UuidSchema }).strict(),
  z.object({ type: z.literal('artboard.create'), variantId: UuidSchema, artboard: ArtboardDocumentV1Schema }).strict(),
  z.object({ type: z.literal('artboard.reorder'), variantId: UuidSchema, artboardIds: z.array(UuidSchema).max(30) }).strict(),
  z.object({ type: z.literal('artboard.replace'), artboard: ArtboardDocumentV1Schema }).strict(),
  z.object({ type: z.literal('artboard.delete'), artboardId: UuidSchema }).strict(),
  z.object({ type: z.literal('snapshot.create'), snapshotId: UuidSchema, name: text, designScope: DesignScopeSchema.optional(), briefReviewId: UuidSchema.optional() }).strict()
    .refine(({ name, designScope }) => designScope === undefined || name.trim().length > 0, { path: ['name'], message: 'Design checkpoint name must not be blank' }),
  z.object({ type: z.literal('snapshot.restore'), snapshotId: UuidSchema }).strict(),
  z.object({ type: z.literal('snapshot.pin'), snapshotId: UuidSchema, pinned: z.boolean() }).strict(),
]);
/** Bounded proof metadata only: no prior design bodies or competing writable state. */
export const RevisionHistoryV1Schema = z.object({
  schemaVersion: version,
  entries: z.array(z.object({ revision, paths: z.array(z.string()) }).strict()).max(100),
}).strict();
export const TransactionV1Schema = z.object({
  schemaVersion: version,
  taskId: UuidSchema,
  baseTaskRevision: revision,
  operations: z.array(TransactionOperationV1Schema).min(1),
}).strict();

export type TaskManifestV1 = z.infer<typeof TaskManifestV1Schema>;
export type ArtboardDocumentV1 = z.infer<typeof ArtboardDocumentV1Schema>;
export type BriefV1 = z.infer<typeof BriefV1Schema>;
export type TransactionV1 = z.infer<typeof TransactionV1Schema>;
export type SnapshotV1 = z.infer<typeof SnapshotV1Schema>;
export type DesignScope = z.infer<typeof DesignScopeSchema>;
export type PrototypeInteractionV1 = z.infer<typeof PrototypeInteractionV1Schema>;

export interface DesignVersionEntry {
  snapshotId: string;
  version: string;
  title: string;
  scope: DesignScope;
  capturedTaskRevision: number;
  createdAt: string;
  artboards?: number;
}
export interface DesignVersionSummary {
  status: 'unversioned' | 'version' | 'draft';
  label: string;
  version: string | null;
  snapshotId: string | null;
  title?: string;
  scope?: DesignScope;
  capturedTaskRevision?: number;
}
export type BriefVersion =
  | { status: 'draft' | 'stale'; version: string; scope: DesignScope; reviewId: string }
  | { status: 'published'; version: string; scope: DesignScope; snapshotId: string }
  | { status: 'unassigned'; version: string; scope: DesignScope };

/** A presentation DTO, never accepted by the transaction engine. Newer bytes
 * are read through a separate common-field schema, not the writable V1 parser. */
export type TaskReadView = Omit<TaskManifestV1, 'schemaVersion'> & {
  schemaVersion: number;
  readOnly?: true;
  upgradeNotice?: string;
  designVersion?: DesignVersionSummary;
  briefVersion?: BriefVersion;
  designVersions?: DesignVersionEntry[];
};
// Presentation-only nested records tolerate future metadata. The writable V1
// schemas stay strict; these parsers never normalize or write canonical bytes.
const AssetCommonReadSchema = z.object({ object: Sha256Schema, mediaType: AssetMediaTypeV1Schema, byteLength: z.number().int().positive().max(500_000_000) });
const SnapshotCommonReadSchema = z.object({ schemaVersion: version, id: UuidSchema, taskRevision: revision, manifestObject: Sha256Schema, kind: z.enum(['automatic', 'manual']), name: text.optional(), pinned: z.boolean(), createdAt: timestamp });
const TaskCommonReadSchema = z.object({
  schemaVersion: z.number().int().min(2), taskId: UuidSchema, taskRevision: revision, name: text,
  briefObject: Sha256Schema.nullable().optional().default(null),
  nextVariantNumber: z.number().int().positive().optional().default(1),
  variants: z.array(VariantV1Schema.strip().extend({ artboards: z.array(ArtboardReferenceV1Schema.strip()) })).max(30),
  updatedAt: timestamp, snapshots: z.array(SnapshotCommonReadSchema).optional().catch([]).default([]),
  artboardNumbers: z.record(UuidSchema, z.number().int().positive()).optional(),
  assets: z.array(AssetCommonReadSchema).optional(),
});
export function parseTaskReadView(input: unknown): TaskReadView {
  if (typeof input === 'object' && input !== null && 'schemaVersion' in input && typeof input.schemaVersion === 'number' && input.schemaVersion > 1) {
    const parsed = TaskCommonReadSchema.safeParse(input);
    if (!parsed.success) throw new DesignCanvasError('SCHEMA_TOO_NEW', 'This newer task has unsupported common fields. Upgrade DesignCanvas to view it safely.');
    return { ...parsed.data, readOnly: true, upgradeNotice: 'This task uses a newer schema. Upgrade DesignCanvas to edit it; this view is read-only.' };
  }
  return parseWritableManifest(input);
}

export function parseWritableManifest(input: unknown): TaskManifestV1 {
  if (typeof input === 'object' && input !== null && 'schemaVersion' in input && typeof input.schemaVersion === 'number' && input.schemaVersion > 1) {
    throw new DesignCanvasError('SCHEMA_TOO_NEW', 'Task schema is newer than this version of DesignCanvas; upgrade before writing');
  }
  return TaskManifestV1Schema.parse(input);
}
