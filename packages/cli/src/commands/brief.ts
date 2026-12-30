import { applyTransaction, BriefV1Schema, DesignCanvasError, DesignScopeSchema, designVersionEntry, openTask, readBriefObject, readSnapshotManifest, readTask, resolveBriefVersion, UuidSchema } from '@designcanvas/core';
import { z } from 'zod';
import { parseInput } from '../io.js';
import { RevisionInput, TaskInput } from './schema.js';
import type { Command } from './index.js';

export const briefCommands: Record<string, Command> = {
  'brief set': { async execute(project, input) {
    const { taskId, baseTaskRevision, brief, designScope, briefReviewId } = parseInput(RevisionInput.extend({
      brief: BriefV1Schema, designScope: DesignScopeSchema.optional(), briefReviewId: UuidSchema.optional(),
    }), input);
    return applyTransaction(project, {
      schemaVersion: 1, taskId, baseTaskRevision, operations: [{ type: 'brief.set', brief, designScope, briefReviewId }],
    });
  } },
  'brief show': { async execute(project, input) {
    const { taskId, includeVersion, snapshotId } = parseInput(TaskInput.extend({
      includeVersion: z.boolean().optional(), snapshotId: UuidSchema.optional(),
    }), input);
    const task = openTask(project, taskId);
    const manifest = await readTask(project, taskId);
    if (snapshotId) {
      const snapshot = manifest.snapshots.find(item => item.id === snapshotId);
      if (!snapshot) throw new DesignCanvasError('SNAPSHOT_NOT_FOUND', 'Snapshot does not exist');
      const captured = await readSnapshotManifest(task, snapshot);
      if (!captured) throw new DesignCanvasError('INVALID_SNAPSHOT', 'Snapshot contents are unavailable');
      const brief = captured.briefObject ? await readBriefObject(task, captured.briefObject) : null;
      if (!includeVersion || !brief) return brief;
      const entry = designVersionEntry(snapshot);
      const version = entry ? { status: 'published', version: entry.version, scope: entry.scope, snapshotId } : null;
      return { brief, version, taskRevision: captured.taskRevision };
    }
    if (!manifest.briefObject) return null;
    const brief = await readBriefObject(task, manifest.briefObject);
    if (!includeVersion) return brief;
    const version = await resolveBriefVersion(manifest, manifest.snapshots, snapshot => readSnapshotManifest(task, snapshot));
    return { brief, version, taskRevision: manifest.taskRevision };
  } },
};
