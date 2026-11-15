import { spawn } from 'node:child_process';
import { isAbsolute, relative, sep } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { DesignCanvasError } from '@designcanvas/core';
import type { OpenSession } from './open-sessions.js';

type OrcaErrorCode = 'ORCA_UNAVAILABLE' | 'ORCA_RUNTIME_UNAVAILABLE' | 'ORCA_UNSUPPORTED_VERSION' | 'OPEN_TIMEOUT' | 'OPEN_FAILED';
const messages: Record<OrcaErrorCode, string> = {
  ORCA_UNAVAILABLE: 'Orca CLI was not found; install Orca or set ORCA_CLI_COMMAND',
  ORCA_RUNTIME_UNAVAILABLE: 'Start the Orca application and retry',
  ORCA_UNSUPPORTED_VERSION: 'Update Orca to a version supporting stable browser page selection',
  OPEN_TIMEOUT: 'Studio did not finish opening before the timeout; the tab was kept',
  OPEN_FAILED: 'Orca could not open Studio in a local workspace (folder or Git)',
};
export class OrcaHostError extends DesignCanvasError {
  constructor(code: OrcaErrorCode, reason?: 'remote-worktree') { super(code, reason === 'remote-worktree' ? 'Remote Orca workspaces cannot access the local Studio server' : messages[code]); this.name = 'OrcaHostError'; }
}
export function resolveOrcaCommand(env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform): string {
  return env.ORCA_CLI_COMMAND || (platform === 'linux' ? 'orca-ide' : 'orca');
}
// Never attach subprocess output/errors to an exception: navigation can echo the
// one-time URL on either stream, including in JSON error messages.
async function run(command: string, args: string[], timeoutMs = 10_000, maximumBytes = 1024 * 1024): Promise<{ stdout: string; code: number | null }> {
  return new Promise((resolve, reject) => {
    const child = spawn(resolveOrcaCommand(), [...command.split(' '), ...args], { shell: false, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = ''; let size = 0; let finished = false;
    const fail = (error: OrcaHostError) => { if (finished) return; finished = true; clearTimeout(timer); child.kill(); reject(error); };
    const timer = setTimeout(() => fail(new OrcaHostError('OPEN_TIMEOUT')), Math.max(1, timeoutMs));
    child.stdout.on('data', (chunk: Buffer) => { size += chunk.length; if (size > maximumBytes) fail(new OrcaHostError('OPEN_FAILED')); else stdout += chunk.toString(); });
    child.stderr.resume();
    child.once('error', error => fail(new OrcaHostError('code' in error && error.code === 'ENOENT' ? 'ORCA_UNAVAILABLE' : 'OPEN_FAILED')));
    child.once('close', code => { if (finished) return; finished = true; clearTimeout(timer); resolve({ stdout, code }); });
  });
}
export async function orcaJson<T>(command: string, args: string[], options: { timeoutMs?: number; maximumBytes?: number } = {}): Promise<T> {
  if (options.maximumBytes !== undefined && (!Number.isSafeInteger(options.maximumBytes) || options.maximumBytes < 1 || options.maximumBytes > 256 * 1024 * 1024)) throw new OrcaHostError('OPEN_FAILED');
  const { stdout, code } = await run(command, [...args, '--json'], options.timeoutMs, options.maximumBytes);
  let envelope: { ok?: unknown; result?: T; error?: { code?: unknown } };
  try { envelope = JSON.parse(stdout) as typeof envelope; } catch { throw new OrcaHostError('OPEN_FAILED'); }
  if (!envelope || typeof envelope !== 'object') throw new OrcaHostError('OPEN_FAILED');
  if (code !== 0 || envelope.ok !== true || !Object.hasOwn(envelope, 'result')) {
    if (envelope.error?.code === 'browser_timeout') throw new OrcaHostError('OPEN_TIMEOUT');
    if (['browser_host_unavailable', 'runtime_unavailable', 'orca_runtime_unavailable'].includes(String(envelope.error?.code))) throw new OrcaHostError('ORCA_RUNTIME_UNAVAILABLE');
    throw new OrcaHostError('OPEN_FAILED');
  }
  return envelope.result as T;
}
export async function checkOrcaHost(): Promise<void> {
  for (const command of ['goto', 'tab show', 'tab close']) {
    const help = await run(command, ['--help']);
    if (help.code !== 0 || !/(?:^|\s)--page(?:\s|[=<])/.test(help.stdout)) throw new OrcaHostError('ORCA_UNSUPPORTED_VERSION');
  }
}
export async function checkOrcaCli(): Promise<void> {
  const version = await run('--version', []);
  if (version.code !== 0 || !/\d+\.\d+\.\d+/.test(version.stdout)) throw new OrcaHostError('ORCA_UNAVAILABLE');
  await checkOrcaHost();
}
interface Worktree { hostId?: string; identity?: { executionHostId?: string }; path?: string }
function requireLocal(worktree: Worktree | undefined): void {
  if (!worktree) throw new OrcaHostError('OPEN_FAILED');
  if (worktree.hostId !== 'local' || (worktree.identity?.executionHostId !== undefined && worktree.identity.executionHostId !== 'local')) throw new OrcaHostError('OPEN_FAILED', 'remote-worktree');
}
function containsProject(worktree: Worktree, projectRoot: string): boolean {
  if (typeof worktree.path !== 'string' || !isAbsolute(worktree.path) || !isAbsolute(projectRoot)) return false;
  const path = relative(worktree.path, projectRoot);
  return path !== '..' && !path.startsWith(`..${sep}`) && !isAbsolute(path);
}
export async function selectLocalWorktree(projectRoot: string): Promise<string> {
  let current: Worktree | undefined;
  try { current = (await orcaJson<{ worktree?: Worktree }>('worktree show', ['--worktree', 'current'])).worktree; }
  catch (error) { if (!(error instanceof OrcaHostError) || error.code !== 'OPEN_FAILED' || projectRoot === 'current') throw error; }
  if (current) {
    requireLocal(current);
    if (projectRoot === 'current' || containsProject(current, projectRoot)) return 'current';
  }
  if (projectRoot === 'current' || !isAbsolute(projectRoot)) throw new OrcaHostError('OPEN_FAILED');
  return explicitWorktree(projectRoot);
}
async function explicitWorktree(projectRoot: string): Promise<string> {
  const selector = `path:${projectRoot}`;
  const selected = (await orcaJson<{ worktree?: Worktree }>('worktree show', ['--worktree', selector])).worktree;
  requireLocal(selected);
  if (!selected || !containsProject(selected, projectRoot)) throw new OrcaHostError('OPEN_FAILED');
  return selector;
}
async function worktreeClient(projectRoot: string) {
  let selector = await selectLocalWorktree(projectRoot);
  return async <T>(command: string, args: string[], options: { timeoutMs?: number } = {}): Promise<T> => {
    try { return await orcaJson<T>(command, [...args, '--worktree', selector], options); }
    catch (error) {
      // A failed navigation may already have redeemed its one-time token.
      if (command === 'goto' || selector !== 'current' || projectRoot === 'current' || !(error instanceof OrcaHostError) || error.code !== 'OPEN_FAILED') throw error;
      selector = await explicitWorktree(projectRoot);
      return orcaJson<T>(command, [...args, '--worktree', selector], options);
    }
  };
}
interface Tab { browserPageId: string; url: string }
function validTab(tab: unknown): tab is Tab {
  return !!tab && typeof tab === 'object' && 'browserPageId' in tab && typeof tab.browserPageId === 'string' && tab.browserPageId.length > 0 && 'url' in tab && typeof tab.url === 'string';
}
export async function openInOrca(input: { url: string; worktree: string; port: number; timeoutMs?: number }): Promise<{ browserPageId: string; reused: boolean }> {
  await checkOrcaHost();
  const request = await worktreeClient(input.worktree);
  const result = await request<{ tabs?: unknown[] }>('tab list', []);
  if (!Array.isArray(result?.tabs) || !result.tabs.every(validTab)) throw new OrcaHostError('OPEN_FAILED');
  const match = result.tabs.find(tab => tab.url.startsWith(`http://127.0.0.1:${input.port}/`));
  let browserPageId: string;
  if (match) {
    browserPageId = match.browserPageId;
  } else {
    const created = await request<{ browserPageId?: unknown }>('tab create', ['--url', 'about:blank']);
    if (typeof created?.browserPageId !== 'string' || created.browserPageId.length === 0) throw new OrcaHostError('OPEN_FAILED');
    browserPageId = created.browserPageId;
  }
  await request('goto', ['--page', browserPageId, '--url', input.url]);
  const deadline = Date.now() + (input.timeoutMs ?? 15_000);
  while (Date.now() < deadline) {
    const shown = await request<{ tab?: unknown }>('tab show', ['--page', browserPageId], { timeoutMs: deadline - Date.now() });
    if (!validTab(shown?.tab) || shown.tab.browserPageId !== browserPageId) throw new OrcaHostError('OPEN_FAILED');
    if (!shown.tab.url.includes('/open?t=')) return { browserPageId, reused: !!match };
    await delay(Math.min(250, Math.max(0, deadline - Date.now())));
  }
  throw new OrcaHostError('OPEN_TIMEOUT');
}
export async function closeOrcaTabs(projectRoot: string, sessions: OpenSession[]): Promise<void> {
  if (!sessions.length) return;
  const request = await worktreeClient(projectRoot);
  const result = await request<{ tabs?: unknown[] }>('tab list', []);
  if (!Array.isArray(result?.tabs) || !result.tabs.every(validTab)) throw new OrcaHostError('OPEN_FAILED');
  const browserPageIds = result.tabs.filter(tab => sessions.some(session => session.browserPageId === tab.browserPageId && tab.url.startsWith(`http://127.0.0.1:${session.port}/`))).map(tab => tab.browserPageId);
  // Attempt every recorded page even if closing a previous page failed.
  let failure: unknown;
  for (const id of new Set(browserPageIds)) {
    try { await request('tab close', ['--page', id]); }
    catch (error) { failure ??= error; }
  }
  if (failure) throw failure;
}

export async function checkOrcaCapture(): Promise<void> {
  for (const [command, flags] of [['viewport', ['--page', '--width', '--height', '--scale']], ['wait', ['--page', '--fn']], ['full-screenshot', ['--page', '--format']]] as const) {
    const help = await run(command, ['--help']);
    if (help.code !== 0 || flags.some(flag => !new RegExp('(?:^|\\s)' + flag + '(?:\\s|[=<])').test(help.stdout))) throw new OrcaHostError('ORCA_UNSUPPORTED_VERSION');
  }
}
