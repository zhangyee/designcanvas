import { spawn } from 'node:child_process';
import { mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import { nativeHelper } from '../packaged-assets.js';
import { z } from 'zod';
import { DesignCanvasError, UuidSchema } from '@designcanvas/core';
import type { JsonValue, ProjectContext } from '@designcanvas/core';
import { exportPng } from '../export/png.js';
import { sweepExportStaging } from '../export/staging-area.js';
import { prepareExport } from '../export/prepare.js';
import { parseInput } from '../io.js';
import { TaskInput } from './schema.js';
import type { Command } from './index.js';

const Input = TaskInput.extend({ artboardIds: z.array(UuidSchema).min(1).max(30).refine(ids => new Set(ids).size === ids.length).optional(), outputDirectory: z.string().min(1), scale: z.union([z.literal(1), z.literal(2), z.literal(3)]).default(1) });
const Size = z.object({ width: z.number().finite().positive(), height: z.number().finite().positive() });
const Failure = z.object({ code: z.string(), message: z.string() });
const Result = z.object({ artboardId: UuidSchema, taskRevision: z.number().int().nonnegative(), artboardRevision: z.number().int().nonnegative().nullish(), destination: z.string(), logicalSize: Size.nullish(), pixelSize: Size.nullish(), ok: z.boolean(), error: Failure.optional() }).superRefine((result, context) => {
  if (result.ok && (!result.logicalSize || !result.pixelSize || result.error)) context.addIssue({ code: z.ZodIssueCode.custom, message: 'Successful exports require finite sizes and no error' });
  if (!result.ok && !result.error) context.addIssue({ code: z.ZodIssueCode.custom, message: 'Failed exports require an error' });
});
const Response = z.object({ schemaVersion: z.literal(1), results: z.array(Result), error: Failure.optional(), manifest: z.string().optional(), manifestError: Failure.optional(), rolledBack: z.boolean(), affectedDestinations: z.array(z.string()).optional() });

async function runHelper(request: unknown, count: number): Promise<z.infer<typeof Response>> {
  const helper = (await nativeHelper()).path;
  return new Promise((resolveResult, reject) => {
    const child = spawn(helper, [], { stdio: ['pipe', 'pipe', 'pipe'] });
    let stdout = ''; let stderr = ''; let settled = false;
    const fail = (error: Error) => { if (settled) return; settled = true; clearTimeout(timer); child.kill(); reject(error); };
    const timer = setTimeout(() => fail(new DesignCanvasError('EXPORTER_TIMEOUT', 'Native exporter exceeded its batch deadline')), count * 15_000 + 15_000);
    child.on('error', () => fail(new DesignCanvasError('EXPORTER_UNAVAILABLE', 'Native exporter could not start')));
    child.stdin.on('error', () => fail(new DesignCanvasError('EXPORTER_FAILED', 'Native exporter closed its input')));
    child.stdout.on('data', chunk => { stdout += String(chunk); if (stdout.length > 1_048_576) fail(new DesignCanvasError('INVALID_EXPORTER_RESPONSE', 'Native response too large')); });
    child.stderr.on('data', chunk => { stderr = (stderr + String(chunk)).slice(-8192); });
    child.on('close', code => {
      if (settled) return; settled = true; clearTimeout(timer);
      if (code !== 0) { reject(new DesignCanvasError('EXPORTER_FAILED', 'Native exporter exited unsuccessfully', { details: { diagnostics: stderr } })); return; }
      try { resolveResult(Response.parse(JSON.parse(stdout))); }
      catch { reject(new DesignCanvasError('INVALID_EXPORTER_RESPONSE', 'Native exporter returned an invalid response')); }
    });
    child.stdin.end(`${JSON.stringify(request)}\n`);
  });
}

async function exportDesign(project: ProjectContext, input: unknown, format: 'png' | 'pdf') {
  const value = parseInput(Input, input);
  if (!isAbsolute(value.outputDirectory)) throw new DesignCanvasError('INVALID_INPUT', 'Export outputDirectory must be absolute');
  await sweepExportStaging();
  if (format === 'png') {
    const report = await exportPng(project, value);
    if (report.manifestError || report.results.some(result => !result.ok)) throw new DesignCanvasError('PARTIAL_FAILURE', 'Some export outputs could not be written; successful files were retained', { details: report as unknown as JsonValue });
    return report;
  }
  // The native helper owns every output mutation through directory descriptors.
  const outputDirectory = value.outputDirectory;
  const staging = await realpath(await mkdtemp(join(tmpdir(), 'designcanvas-export-')));
  try {
    const { manifest, ids, artboards, assets, preparationErrors } = await prepareExport(project, value, format, staging);
    const response = await runHelper({ schemaVersion: 1, taskId: value.taskId, taskRevision: manifest.taskRevision, inputRoot: staging, canonicalRoot: project.dataRoot, outputDirectory, format, scale: value.scale, timeoutMs: 15000, artboards, assets, preparationResults: [...preparationErrors.values()], artboardOrder: ids }, ids.length);
    if (response.error) throw new DesignCanvasError(response.error.code, response.error.message, { details: response as unknown as JsonValue });
    if (!response.manifest || response.results.length !== ids.length || response.results.some((result, index) => {
      const expectedRevision = artboards.find(board => board.artboardId === ids[index])?.artboardRevision ?? preparationErrors.get(ids[index]!)?.artboardRevision ?? null;
      return result.artboardId !== ids[index] || result.taskRevision !== manifest.taskRevision || (result.artboardRevision ?? null) !== expectedRevision;
    })) throw new DesignCanvasError('INVALID_EXPORTER_RESPONSE', 'Native response does not match the captured revision');
    const results = response.results.map(rendered => {
      return { ...rendered, artboardRevision: rendered.artboardRevision ?? null, logicalSize: rendered.logicalSize ?? null, pixelSize: rendered.pixelSize ?? null };
    });
    const report = { schemaVersion: 1, taskId: value.taskId, taskRevision: manifest.taskRevision, format, scale: format === 'pdf' ? 2 : value.scale, results, manifest: response.manifest, rolledBack: response.rolledBack, ...(response.manifestError ? { manifestError: response.manifestError } : {}) };
    if (report.manifestError || report.results.some(result => !result.ok)) throw new DesignCanvasError('PARTIAL_FAILURE', 'Some export outputs could not be written; successful files were retained', { details: report as unknown as JsonValue });
    return report;
  } finally { await rm(staging, { recursive: true, force: true }); }
}

export const exportCommands: Record<string, Command> = {
  'export png': { execute: (project, input) => exportDesign(project, input, 'png') },
  'export pdf': { execute: (project, input) => exportDesign(project, input, 'pdf') },
};
