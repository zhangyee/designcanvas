import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { constants, realpathSync, statSync } from 'node:fs';
import { mkdir, open } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { homedir } from 'node:os';
import { promisify } from 'node:util';
import { DesignCanvasError } from './errors.js';
import { assertSafePath, isFsError, privateDirectory, readPrivateFile } from './paths.js';
import { atomicWrite, jsonBytes } from './fsync.js';
import { withTaskLock } from './lock.js';

export interface ProjectContext { readonly root: string; readonly dataRoot: string; readonly projectHash: string; readonly runtimeRoot: string }
export interface ProjectOptions { runtimeRoot?: string }
const git = promisify(execFile);
export function openProject(root: string, options: ProjectOptions = {}): ProjectContext {
  const normalized = realpathSync(resolve(root));
  if (!statSync(normalized).isDirectory()) throw new DesignCanvasError('INVALID_PROJECT', 'Project root must be a directory');
  return { root: normalized, dataRoot: join(normalized, '.designcanvas'), projectHash: createHash('sha256').update(normalized).digest('hex'), runtimeRoot: resolve(options.runtimeRoot ?? process.env.DESIGNCANVAS_RUNTIME_ROOT ?? join(homedir(), 'Library/Caches/DesignCanvas/runtime')) };
}
async function addGitExclude(project: ProjectContext): Promise<void> {
  let path: string;
  try {
    const result = await git('git', ['-C', project.root, 'rev-parse', '--git-path', 'info/exclude']);
    path = resolve(project.root, result.stdout.trim());
  } catch (error) {
    // Git is optional. Only a missing executable or a genuine non-repository is ignored.
    if (isFsError(error, 'ENOENT') || (typeof error === 'object' && error !== null && 'stderr' in error && String(error.stderr).includes('not a git repository'))) return;
    throw error;
  }
  // Linked worktrees share the repository's exclude file outside their checkout.
  await mkdir(dirname(path), { recursive: true });
  const file = await open(path, constants.O_RDWR | constants.O_CREAT | constants.O_NOFOLLOW, 0o600);
  try {
    const contents = await file.readFile({ encoding: 'utf8' });
    if (!contents.split(/\r?\n/).includes('.designcanvas/')) {
      await file.write(`${contents.endsWith('\n') || contents === '' ? '' : '\n'}.designcanvas/\n`);
      await file.sync();
    }
  } finally { await file.close(); }
}
// Reserved project metadata lock; never hold it while acquiring a design task lock.
const PROJECT_METADATA_LOCK = 'dc000000-0000-4000-8000-000000000012';

/** Prepare private project data only. Skill installation remains a separate operation. */
export async function ensureProject(root: string, options: ProjectOptions = {}): Promise<ProjectContext> {
  const project = openProject(root, options);
  return withTaskLock(project, PROJECT_METADATA_LOCK, async () => {
    // Validate every canonical destination before publishing metadata.
    for (const name of ['', 'project.json', 'tasks', 'trash']) assertSafePath(project, join(project.dataRoot, name));
    const path = join(project.dataRoot, 'project.json');
    let exists = true;
    try {
      const bytes = await readPrivateFile(project, path);
      let data: unknown;
      try { data = JSON.parse(bytes.toString()); }
      catch { throw new DesignCanvasError('INVALID_PROJECT', 'Project metadata is invalid'); }
      if (typeof data !== 'object' || data === null || !('schemaVersion' in data) || data.schemaVersion !== 1 || !('root' in data) || data.root !== project.root || !('projectHash' in data) || data.projectHash !== project.projectHash) {
        throw new DesignCanvasError('INVALID_PROJECT', 'Project metadata does not match this project');
      }
    } catch (error) {
      if (!isFsError(error, 'ENOENT')) throw error;
      exists = false;
    }
    await privateDirectory(project, project.dataRoot);
    for (const name of ['tasks', 'trash']) await privateDirectory(project, join(project.dataRoot, name));
    if (!exists) await atomicWrite(project, path, jsonBytes({ schemaVersion: 1, root: project.root, projectHash: project.projectHash, createdAt: new Date().toISOString() }));
    await addGitExclude(project);
    return project;
  });
}

/** Compatibility initializer; project preparation never installs a Skill. */
export async function initializeProject(root: string, options: ProjectOptions = {}): Promise<ProjectContext> {
  return ensureProject(root, options);
}
