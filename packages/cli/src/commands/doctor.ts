import { constants } from 'node:fs';
import { access, lstat, open, readdir } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { constants as bufferConstants } from 'node:buffer';
import { getHeapStatistics } from 'node:v8';
import { join } from 'node:path';
import { release } from 'node:os';
import { z } from 'zod';
import { ArtboardDocumentV1Schema, BriefV1Schema, DesignCanvasError, readProcessIdentities, RevisionHistoryV1Schema, TaskManifestV1Schema, UuidSchema, validProcessIdentity } from '@designcanvas/core';
import type { JsonValue, ProcessIdentity, ProjectContext, TaskManifestV1 } from '@designcanvas/core';
import { CommandInput } from './schema.js';
import type { Command } from './index.js';
import { sweepExportStaging } from '../export/staging-area.js';
import { checkWebKitCapture } from '../export/webkit-capture.js';
import { checkOrcaCapture, checkOrcaCli, OrcaHostError, selectLocalWorktree } from '../hosts/orca.js';
import { inspectClaudeSkillLink, validateManagedSkill } from './skill.js';

interface Check { id: string; status: 'pass' | 'warn' | 'fail' | 'skip'; code: string; action: string; readOnly?: boolean }
const Runtime = z.object({ schemaVersion: z.literal(1), host: z.literal('127.0.0.1'), port: z.number().int().min(1).max(65535), pid: z.number().int().min(1).max(0x7fffffff), startedAt: z.string().datetime(), projectHash: z.string().regex(/^[a-f0-9]{64}$/), instanceId: z.string().regex(/^[A-Za-z0-9_-]{43}$/), processIdentity: z.custom<ProcessIdentity>(validProcessIdentity).optional(), runtimeDigest: z.string().regex(/^[a-f0-9]{64}$/).optional(), commandProtocolVersion: z.number().int().optional(), releaseVersion: z.string().optional(), sourceRevision: z.string().optional(), buildKind: z.string().optional() }).strict();
const exists = async (path: string) => { try { await lstat(path); return true; } catch (error) { if (error && typeof error === 'object' && 'code' in error && error.code === 'ENOENT') return false; throw error; } };
async function directory(path: string) { const stat = await lstat(path); if (!stat.isDirectory() || stat.isSymbolicLink() || stat.uid !== process.getuid?.() || (stat.mode & 0o7777) !== 0o700) throw new Error('Unsafe directory'); await access(path, constants.R_OK | constants.W_OK | constants.X_OK); }
class DiagnosticReadLimit extends Error {}
async function privateRead(path: string, maximum?: number): Promise<Buffer> {
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const stat = await file.stat(); if (!stat.isFile() || stat.uid !== process.getuid?.() || (stat.mode & 0o7777) !== 0o600 || !Number.isSafeInteger(stat.size) || stat.size < 0) throw new Error('Unsafe file');
    if (maximum !== undefined && stat.size > maximum) throw new Error('Unsafe control file');
    // Canonical JSON has no product byte quota. Reserve headroom for UTF-8,
    // JSON.parse and strict schema validation instead of a fixed 32 MiB cap.
    // Resource-limited diagnosis is incomplete, never evidence of corruption.
    const heap = getHeapStatistics(); const budget = Math.floor((heap.heap_size_limit - heap.used_heap_size) / 16);
    if (maximum === undefined && (stat.size > budget || stat.size > bufferConstants.MAX_STRING_LENGTH || stat.size > bufferConstants.MAX_LENGTH)) throw new DiagnosticReadLimit();
    const bytes = Buffer.alloc(stat.size); let position = 0;
    while (position < bytes.length) { const { bytesRead } = await file.read(bytes, position, Math.min(1024 * 1024, bytes.length - position), position); if (!bytesRead) throw new Error('Truncated file'); position += bytesRead; }
    if ((await file.stat()).size !== stat.size) throw new Error('Changed file'); return bytes;
  } finally { await file.close(); }
}

/** Never pass arbitrary filesystem/schema/network error text to the report. */
export async function diagnose(project: ProjectContext) {
  await sweepExportStaging();
  const checks: Check[] = []; const add = (id: string, status: Check['status'], code: string, action: string, extra: Partial<Check> = {}) => checks.push({ id, status, code, action, ...extra });
  const platformSupported = process.platform === 'darwin' && ['arm64', 'x64'].includes(process.arch) && Number(release().split('.')[0]) >= 23;
  add('platform', platformSupported ? 'pass' : 'fail', platformSupported ? 'PLATFORM_SUPPORTED' : 'UNSUPPORTED_PLATFORM', platformSupported ? 'No action needed' : 'Use macOS 14 or newer on Apple Silicon or Intel; Windows and Linux are unproven');
  const orcaRequired = process.env.DESIGNCANVAS_EXPORT_BACKEND === 'orca';
  if (!platformSupported) add('webkit-export-capability', 'skip', 'UNSUPPORTED_PLATFORM', 'Resolve the platform check first');
  else {
    try { await checkWebKitCapture(); add('webkit-export-capability', 'pass', 'WEBKIT_RENDERER_INSTALLED', 'No action needed'); }
    catch { add('webkit-export-capability', 'fail', 'WEBKIT_UNAVAILABLE', 'Reinstall the complete DesignCanvas package or Skill'); }
  }
  let orcaCli = false;
  try { await checkOrcaCli(); orcaCli = true; add('orca-cli', 'pass', 'ORCA_CLI_AVAILABLE', 'No action needed'); }
  catch (error) { add('orca-cli', orcaRequired ? 'fail' : 'skip', error instanceof OrcaHostError && error.code === 'ORCA_UNSUPPORTED_VERSION' ? error.code : 'ORCA_UNAVAILABLE', 'Orca is optional. Install or update it to use its browser host.'); }
  if (!orcaCli) add('orca-runtime', 'skip', 'ORCA_CLI_UNAVAILABLE', 'Resolve the Orca CLI check first');
  else {
    try { await selectLocalWorktree(project.root); add('orca-runtime', 'pass', 'ORCA_RUNTIME_AVAILABLE', 'No action needed'); }
    catch { add('orca-runtime', orcaRequired ? 'fail' : 'skip', 'ORCA_RUNTIME_UNAVAILABLE', 'Start Orca and open this project in a local workspace to use its browser'); }
  }
  if (!platformSupported) add('orca-export-capability', 'skip', 'UNSUPPORTED_PLATFORM', 'Resolve the platform check first');
  else if (!orcaCli) add('orca-export-capability', 'skip', 'ORCA_CLI_UNAVAILABLE', 'Resolve the Orca CLI check first');
  else {
    try { await checkOrcaCapture(); add('orca-export-capability', 'pass', 'ORCA_CAPTURE_AVAILABLE', 'No action needed'); }
    catch { add('orca-export-capability', orcaRequired ? 'fail' : 'skip', 'ORCA_UNSUPPORTED_VERSION', 'Update Orca to use its optional export backend'); }
  }
  try { await validateManagedSkill(project.root); add('canonical-skill', 'pass', 'SKILL_MANAGED', 'No action needed'); }
  catch { add('canonical-skill', 'fail', 'SKILL_UNAVAILABLE', 'Install the managed design skill without replacing user files'); }
  try { if (await inspectClaudeSkillLink(project.root) !== 'linked') throw new Error('Missing alias'); add('claude-skill-link', 'pass', 'SKILL_CLAUDE_LINKED', 'No action needed'); }
  catch { add('claude-skill-link', 'fail', 'SKILL_CLAUDE_LINK_FAILED', 'Run init or repair the Claude skill alias without replacing user files'); }
  let storage = false;
  try { await directory(project.dataRoot); for (const name of ['tasks', 'trash']) await directory(join(project.dataRoot, name)); const metadata: unknown = JSON.parse((await privateRead(join(project.dataRoot, 'project.json'))).toString());
    if (!metadata || typeof metadata !== 'object' || !('root' in metadata) || metadata.root !== project.root || !('projectHash' in metadata) || metadata.projectHash !== project.projectHash) throw new Error('Invalid project');
    storage = true; add('storage', 'pass', 'STORAGE_ACCESSIBLE', 'No action needed');
  } catch { add('storage', 'fail', await exists(project.dataRoot) ? 'UNSAFE_STORAGE' : 'PROJECT_NOT_INITIALIZED', 'Initialize the project or repair owned private storage permissions'); }
  if (!storage) add('canonical-schema', 'skip', 'STORAGE_UNAVAILABLE', 'Resolve the storage check first');
  else {
    let newer = false; let invalid = false; let limited = false;
    try {
      const metadata = JSON.parse((await privateRead(join(project.dataRoot, 'project.json'))).toString()); if (metadata.schemaVersion > 1) newer = true; else if (metadata.schemaVersion !== 1) invalid = true;
      for (const name of (await readdir(join(project.dataRoot, 'tasks'))).sort()) {
        if (!UuidSchema.safeParse(name).success) continue;
        const task = join(project.dataRoot, 'tasks', name); await directory(task);
        const raw = JSON.parse((await privateRead(join(task, 'task.json'))).toString());
        if (typeof raw.schemaVersion === 'number' && raw.schemaVersion > 1) { newer = true; continue; }
        const manifest = TaskManifestV1Schema.parse(raw); if (manifest.taskId !== name) throw new Error('Task identity'); await directory(join(task, 'objects'));
        const readJson = async (sha: string) => {
          const bytes = await privateRead(join(task, 'objects', sha)); if (createHash('sha256').update(bytes).digest('hex') !== sha) throw new Error('Corrupt object');
          const body: unknown = JSON.parse(bytes.toString());
          if (body && typeof body === 'object' && 'schemaVersion' in body && typeof body.schemaVersion === 'number' && body.schemaVersion > 1) { newer = true; return undefined; }
          return body;
        };
        const seen = new Set<string>();
        const visit = async (body: TaskManifestV1): Promise<void> => {
          if (body.taskId !== name) throw new Error('Snapshot identity');
          if (body.briefObject) { const brief = await readJson(body.briefObject); if (brief !== undefined) BriefV1Schema.parse(brief); }
          if (body.historyObject) { const history = await readJson(body.historyObject); if (history !== undefined) RevisionHistoryV1Schema.parse(history); }
          for (const ref of body.variants.flatMap(variant => variant.artboards)) {
            const document = await readJson(ref.object); if (document !== undefined && ArtboardDocumentV1Schema.parse(document).id !== ref.id) throw new Error('Artboard identity');
          }
          // Binary objects remain streamed by their serving/export consumers;
          // diagnosis checks only the owned file identity and declared size.
          for (const asset of body.assets ?? []) {
            const file = await open(join(task, 'objects', asset.object), constants.O_RDONLY | constants.O_NOFOLLOW);
            try { const stat = await file.stat(); if (!stat.isFile() || stat.uid !== process.getuid?.() || (stat.mode & 0o7777) !== 0o600 || stat.size !== asset.byteLength) throw new Error('Unsafe asset'); } finally { await file.close(); }
          }
          for (const snapshot of body.snapshots) {
            if (seen.has(snapshot.manifestObject)) continue; seen.add(snapshot.manifestObject);
            const saved = await readJson(snapshot.manifestObject); if (saved !== undefined) await visit(TaskManifestV1Schema.parse(saved));
          }
        };
        await visit(manifest);
      }
    } catch (error) {
      if (error instanceof DiagnosticReadLimit || error && typeof error === 'object' && 'code' in error && ['ENOMEM', 'ERR_STRING_TOO_LONG', 'ERR_BUFFER_TOO_LARGE'].includes(String(error.code))) limited = true;
      else invalid = true;
    }
    if (invalid) add('canonical-schema', 'fail', 'CANONICAL_SCHEMA_INVALID', 'Restore valid canonical data or upgrade before writing');
    else if (limited) add('canonical-schema', 'skip', 'CANONICAL_CHECK_LIMIT', 'Retry doctor with more Node diagnostic memory; canonical data was not fully checked', { readOnly: true });
    else if (newer) add('canonical-schema', 'warn', 'SCHEMA_TOO_NEW', 'Upgrade DesignCanvas; newer canonical data is read-only', { readOnly: true });
    else add('canonical-schema', 'pass', 'SCHEMA_READABLE', 'No action needed');
  }
  if (!storage) add('comments-sidecar', 'skip', 'STORAGE_UNAVAILABLE', 'Resolve the storage check first');
  else {
    try {
      let found = false;
      for (const name of await readdir(join(project.dataRoot, 'tasks'))) {
        if (!UuidSchema.safeParse(name).success) continue;
        const task = join(project.dataRoot, 'tasks', name); await directory(task);
        const path = join(task, 'comments.json');
        if (!(await exists(path))) continue;
        // Sidecar contents are intentionally never read into diagnostic memory.
        const entry = await lstat(path); if (!entry.isFile() || entry.isSymbolicLink()) throw new Error('Unsafe sidecar');
        const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
        try { const stat = await file.stat(); if (!stat.isFile() || stat.uid !== process.getuid?.() || (stat.mode & 0o7777) !== 0o600) throw new Error('Unsafe sidecar'); }
        finally { await file.close(); }
        found = true;
      }
      add('comments-sidecar', 'pass', found ? 'COMMENTS_PRIVATE' : 'COMMENTS_EMPTY', 'No action needed');
    } catch { add('comments-sidecar', 'fail', 'UNSAFE_COMMENTS_SIDECAR', 'Repair owned private comments storage without exposing comment bodies'); }
  }
  const runtime = join(project.runtimeRoot, project.projectHash); const descriptorPath = join(runtime, 'server.json'); const tokenPath = join(runtime, 'cli-token');
  let descriptor: z.infer<typeof Runtime> | undefined; let token: string | undefined; let runtimeSafe = true;
  if (await exists(project.runtimeRoot)) { try { await directory(project.runtimeRoot); } catch { runtimeSafe = false; add('runtime-directory', 'fail', 'UNSAFE_RUNTIME_PERMISSIONS', 'Repair owned runtime directory permissions or stop and clear stale runtime state'); } }
  if (runtimeSafe && await exists(runtime)) { try { await directory(runtime); add('runtime-directory', 'pass', 'RUNTIME_DIRECTORY_PRIVATE', 'No action needed'); } catch { runtimeSafe = false; add('runtime-directory', 'fail', 'UNSAFE_RUNTIME_PERMISSIONS', 'Repair owned runtime directory permissions or stop and clear stale runtime state'); } }
  else if (runtimeSafe) add('runtime-directory', 'skip', 'SERVER_OFFLINE', 'Run open to start Studio');
  if (runtimeSafe) {
    if (await exists(tokenPath)) {
      try { token = (await privateRead(tokenPath, 1024)).toString(); if (!/^[A-Za-z0-9_-]{43}$/.test(token)) throw new Error('Invalid token'); add('runtime-token', 'pass', 'RUNTIME_TOKEN_PRIVATE', 'No action needed'); }
      catch { add('runtime-token', 'fail', 'UNSAFE_RUNTIME_PERMISSIONS', 'Repair the private CLI credential file or stop and clear stale runtime state'); }
    } else add('runtime-token', await exists(descriptorPath) ? 'fail' : 'skip', await exists(descriptorPath) ? 'RUNTIME_TOKEN_MISSING' : 'SERVER_OFFLINE', 'Run open to start Studio');
    if (await exists(descriptorPath)) {
      try { descriptor = Runtime.parse(JSON.parse((await privateRead(descriptorPath, 4096)).toString())); if (descriptor.projectHash !== project.projectHash) throw new Error('Wrong project'); add('runtime-descriptor', 'pass', 'RUNTIME_DESCRIPTOR_VALID', 'No action needed'); }
      catch { add('runtime-descriptor', 'fail', 'RUNTIME_DESCRIPTOR_INVALID', 'Stop and clear stale or malformed runtime state, then run open'); }
    } else add('runtime-descriptor', token ? 'fail' : 'skip', token ? 'RUNTIME_RESIDUE' : 'SERVER_OFFLINE', 'Run open to start Studio');
  } else { add('runtime-token', 'skip', 'UNSAFE_RUNTIME_DIRECTORY', 'Resolve the runtime directory check first'); add('runtime-descriptor', 'skip', 'UNSAFE_RUNTIME_DIRECTORY', 'Resolve the runtime directory check first'); }
  if (!descriptor || !token) add('server-health', 'skip', !descriptor && !token && runtimeSafe && !(await exists(descriptorPath)) && !(await exists(tokenPath)) ? 'SERVER_OFFLINE' : 'RUNTIME_UNAVAILABLE', 'Run open to start Studio');
  else {
    try {
      let alive = true; try { process.kill(descriptor.pid, 0); } catch { alive = false; }
      const response = await fetch('http://127.0.0.1:' + descriptor.port + '/health', { headers: { authorization: 'Bearer ' + token }, signal: AbortSignal.timeout(1000), redirect: 'error' });
      const health = await response.json() as Record<string, unknown>;
      const identity = (await readProcessIdentities([descriptor.pid])).get(descriptor.pid);
      if (!response.ok || health.projectHash !== project.projectHash || !alive || health.pid !== descriptor.pid || health.instanceId !== descriptor.instanceId || health.startedAt !== descriptor.startedAt || !identity || !descriptor.processIdentity || identity.bootId !== descriptor.processIdentity.bootId || identity.startedAt !== descriptor.processIdentity.startedAt) add('server-health', 'fail', 'RUNTIME_IDENTITY_MISMATCH', 'Stop and clear stale runtime state; never signal a PID from the descriptor');
      else add('server-health', 'pass', 'LOCALHOST_HEALTHY', 'No action needed');
    } catch { add('server-health', 'fail', 'SERVER_UNHEALTHY', 'Stop and clear stale runtime state, then run open'); }
  }
  const report = { schemaVersion: 1, healthy: !checks.some(check => check.status === 'fail'), checks };
  if (!report.healthy) throw new DesignCanvasError('DOCTOR_FAILED', 'Some local checks require action', { details: report as unknown as JsonValue }); return report;
}
export const doctorCommands: Record<string, Command> = { doctor: { async execute(project, input) {
  if (!CommandInput.safeParse(input).success) throw new DesignCanvasError('INVALID_INPUT', 'Doctor accepts only schemaVersion: 1');
  return diagnose(project);
} } };
