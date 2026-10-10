import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { access, link, lstat, mkdir, mkdtemp, open, realpath, rm, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, isAbsolute, join, parse, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';
import { ArtboardDocumentV1Schema, DesignCanvasError, ensureArtboardProjection, getObject, openTask, projectArtboard, readTask, UuidSchema } from '@designcanvas/core';
import type { ArtboardDocumentV1, JsonValue, ProjectContext } from '@designcanvas/core';
import { assetType, projectionReferencesAsset } from '../../../server/src/routes/assets.js';
import { parseInput } from '../io.js';
import { TaskInput } from './schema.js';
import type { Command } from './index.js';

const Input = TaskInput.extend({ artboardIds: z.array(UuidSchema).min(1).max(30).refine(ids => new Set(ids).size === ids.length).optional(), outputDirectory: z.string().min(1), scale: z.union([z.literal(1), z.literal(2), z.literal(3)]).default(1) });
const Size = z.object({ width: z.number().finite().positive(), height: z.number().finite().positive() });
const Failure = z.object({ code: z.string(), message: z.string() });
const Result = z.object({ artboardId: UuidSchema, taskRevision: z.number().int().nonnegative(), artboardRevision: z.number().int().nonnegative(), destination: z.string(), logicalSize: Size.nullish(), pixelSize: Size.nullish(), ok: z.boolean(), error: Failure.optional() }).superRefine((result, context) => {
  if (result.ok && (!result.logicalSize || !result.pixelSize || result.error)) context.addIssue({ code: z.ZodIssueCode.custom, message: 'Successful exports require finite sizes and no error' });
  if (!result.ok && !result.error) context.addIssue({ code: z.ZodIssueCode.custom, message: 'Failed exports require an error' });
});
const Response = z.object({ schemaVersion: z.literal(1), results: z.array(Result), error: Failure.optional() });
type ItemResult = Omit<z.infer<typeof Result>, 'artboardRevision' | 'logicalSize' | 'pixelSize'> & { artboardRevision: number | null; logicalSize: z.infer<typeof Size> | null; pixelSize: z.infer<typeof Size> | null };

async function safeDirectory(path: string, forbiddenRoot?: string): Promise<string> {
  const forbidden = forbiddenRoot === undefined ? undefined : await realpath(forbiddenRoot);
  const check = (candidate: string) => {
    if (forbidden === undefined) return;
    const inside = relative(forbidden, candidate);
    if (inside === '' || (!isAbsolute(inside) && inside !== '..' && !inside.startsWith(`..${sep}`))) throw new DesignCanvasError('UNSAFE_PATH', 'Export destination must be outside canonical storage');
  };
  const inspect = async (target: string) => {
    let current = parse(target).root;
    for (const component of relative(current, target).split(sep)) {
      const candidate = join(current, component);
      try {
        const stats = await lstat(candidate);
        // Only fixed macOS system aliases are normalized. All user links are rejected.
        if (stats.isSymbolicLink() && candidate !== '/var' && candidate !== '/tmp') throw new DesignCanvasError('UNSAFE_PATH', 'Export destination may not contain symbolic links');
        // Resolve every existing component, including filesystem case aliases, before
        // comparing containment or appending a child which does not exist yet.
        current = await realpath(candidate);
      } catch (error) {
        if (!(error && typeof error === 'object' && 'code' in error && error.code === 'ENOENT')) throw error;
        current = candidate;
      }
      check(current);
    }
    return current;
  };
  const destination = await inspect(resolve(path));
  await mkdir(destination, { recursive: true, mode: 0o700 });
  // Recheck the actual created path before any file publication.
  return inspect(destination);
}

async function nativeHelper(): Promise<string> {
  if (process.platform !== 'darwin') throw new DesignCanvasError('UNSUPPORTED_PLATFORM', 'Native export requires macOS');
  const candidates = ['../native/designcanvas-exporter', ...['../../native-exporter', '../../../native-exporter'].flatMap(root => ['release', 'debug', 'out/Products/Release', 'out/Products/Debug'].map(configuration => `${root}/.build/${configuration}/designcanvas-exporter`))];
  for (const candidate of candidates) {
    const path = fileURLToPath(new URL(candidate, import.meta.url));
    try { await access(path, constants.X_OK); return path; } catch { /* Try the next packaged/development location. */ }
  }
  throw new DesignCanvasError('EXPORTER_UNAVAILABLE', 'Build the native exporter before exporting');
}

async function runHelper(request: unknown, count: number): Promise<z.infer<typeof Response>> {
  const helper = await nativeHelper();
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

async function publishManifest(destination: string, value: unknown): Promise<void> {
  await safeDirectory(dirname(destination));
  const temporary = join(dirname(destination), `.manifest-${randomUUID()}`);
  const file = await open(temporary, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
  try {
    await file.writeFile(`${JSON.stringify(value, null, 2)}\n`); await file.sync(); await file.close();
    await link(temporary, destination);
    const directory = await open(dirname(destination), constants.O_RDONLY); try { await directory.sync(); } finally { await directory.close(); }
  } finally { await file.close(); await unlink(temporary); }
}

async function exportDesign(project: ProjectContext, input: unknown, format: 'png' | 'pdf') {
  const value = parseInput(Input, input);
  if (!isAbsolute(value.outputDirectory)) throw new DesignCanvasError('INVALID_INPUT', 'Export outputDirectory must be absolute');
  const outputDirectory = await safeDirectory(value.outputDirectory, project.dataRoot);
  const manifest = await readTask(project, value.taskId);
  const references = manifest.variants.flatMap(variant => variant.artboards);
  const ids = value.artboardIds ?? references.map(board => board.id);
  if (ids.length === 0) throw new DesignCanvasError('INVALID_INPUT', 'Select at least one artboard');
  const staging = await realpath(await mkdtemp(join(tmpdir(), 'designcanvas-export-')));
  try {
    const artboards: { artboardId: string; artboardRevision: number; width: number; height: number; projection: string }[] = []; const assets: Record<string, { file: string; mimeType: string }> = {};
    const preparationErrors = new Map<string, ItemResult>();
    for (const id of ids) {
      const reference = references.find(board => board.id === id);
      if (!reference) throw new DesignCanvasError('ARTBOARD_NOT_FOUND', 'Selected artboard is not in this task');
      let document: ArtboardDocumentV1 | undefined;
      try {
        document = ArtboardDocumentV1Schema.parse(JSON.parse(Buffer.from(await getObject(openTask(project, value.taskId), reference.object)).toString()));
        const html = await ensureArtboardProjection(project, value.taskId, id);
        if (html !== projectArtboard(document)) throw new DesignCanvasError('REVISION_CONFLICT', 'Task changed while preparing export; retry against the current revision');
        await writeFile(join(staging, `${id}.dc.html`), html, { mode: 0o600, flag: 'wx' });
        for (const match of html.matchAll(/\/assets\/([a-f0-9]{64})/g)) {
          const sha = match[1]!; if (assets[sha] || !projectionReferencesAsset(html, sha)) continue;
          const bytes = await getObject(openTask(project, value.taskId), sha);
          const mimeType = assetType(bytes);
          if (mimeType === 'application/octet-stream') throw new DesignCanvasError('INVALID_ASSET', 'Export supports passive local images and WOFF fonts');
          await writeFile(join(staging, sha), bytes, { mode: 0o600, flag: 'wx' });
          assets[sha] = { file: sha, mimeType };
        }
        artboards.push({ artboardId: id, artboardRevision: document.artboardRevision, width: document.width, height: document.height, projection: `${id}.dc.html` });
      } catch (error) {
        if (error instanceof DesignCanvasError && error.code === 'REVISION_CONFLICT') throw error;
        const scale = format === 'pdf' ? 2 : value.scale;
        const pixelSize = document && Number.isFinite(document.width * scale) && Number.isFinite(document.height * scale) ? { width: Math.ceil(document.width * scale), height: Math.ceil(document.height * scale) } : null;
        preparationErrors.set(id, { artboardId: id, taskRevision: manifest.taskRevision, artboardRevision: document?.artboardRevision ?? null, destination: join(outputDirectory, format === 'pdf' ? 'export.pdf' : `${id}.png`), logicalSize: document ? { width: document.width, height: document.height } : null, pixelSize, ok: false, error: { code: error instanceof DesignCanvasError ? error.code : 'PREPARATION_FAILED', message: error instanceof Error ? error.message : 'Cannot prepare artboard' } });
      }
    }
    if ((await readTask(project, value.taskId)).taskRevision !== manifest.taskRevision) throw new DesignCanvasError('REVISION_CONFLICT', 'Task changed while preparing export');
    const response: z.infer<typeof Response> = artboards.length ? await runHelper({ schemaVersion: 1, taskId: value.taskId, taskRevision: manifest.taskRevision, inputRoot: staging, outputDirectory, format, scale: value.scale, timeoutMs: 15000, artboards, assets }, artboards.length) : { schemaVersion: 1, results: [] };
    if (response.error) throw new DesignCanvasError(response.error.code, response.error.message);
    if (response.results.length !== artboards.length || response.results.some((result, index) => result.artboardId !== artboards[index]!.artboardId || result.taskRevision !== manifest.taskRevision || result.artboardRevision !== artboards[index]!.artboardRevision)) throw new DesignCanvasError('INVALID_EXPORTER_RESPONSE', 'Native response does not match the captured revision');
    const results = ids.map(id => {
      const preparedError = preparationErrors.get(id);
      if (preparedError) return preparedError;
      const rendered = response.results.find(result => result.artboardId === id)!;
      return { ...rendered, logicalSize: rendered.logicalSize ?? null, pixelSize: rendered.pixelSize ?? null };
    });
    const report: { schemaVersion: number; taskId: string; taskRevision: number; format: string; scale: number; results: ItemResult[]; manifest: string; manifestError?: { code: string; message: string } } = { schemaVersion: 1, taskId: value.taskId, taskRevision: manifest.taskRevision, format, scale: format === 'pdf' ? 2 : value.scale, results, manifest: join(outputDirectory, 'manifest.json') };
    try { await publishManifest(report.manifest, report); }
    catch { report.manifestError = { code: 'MANIFEST_WRITE_FAILED', message: 'Export files were retained but the manifest destination is occupied or unwritable' }; }
    if (report.manifestError || report.results.some(result => !result.ok)) throw new DesignCanvasError('PARTIAL_FAILURE', 'Some export outputs could not be written; successful files were retained', { details: report as unknown as JsonValue });
    return report;
  } finally { await rm(staging, { recursive: true, force: true }); }
}

export const exportCommands: Record<string, Command> = {
  'export png': { execute: (project, input) => exportDesign(project, input, 'png') },
  'export pdf': { execute: (project, input) => exportDesign(project, input, 'pdf') },
};
