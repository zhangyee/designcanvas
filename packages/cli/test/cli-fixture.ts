import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach } from 'vitest';
import type { BriefV1 } from '@designcanvas/core';

const bin = resolve('packages/cli/dist/bin.js');
const roots: string[] = [];
afterEach(async () => { await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true, maxRetries: 5 }))); });

export const brief: BriefV1 = { schemaVersion: 1, goal: 'Clear checkout', audience: 'Customers', designType: 'web', target: { width: 800, height: 600 }, artboards: [{ name: 'Checkout', semanticSlot: 'checkout', width: 800, height: 600 }], designSystem: [], assets: [], preserve: [], mayChange: [], contentAssumptions: [], navigation: [], missingAssets: [], confirmed: false };
export function artboard(name = 'Checkout') { return { name, semanticSlot: name.toLowerCase(), width: 800, height: 600, html: '<main><h1>Pay securely</h1><p>Order summary</p><button>Pay now</button></main>' }; }

export async function fixture(localBin = false, options: { fakeOrca?: boolean } = {}) {
  const root = await mkdtemp(join(tmpdir(), 'designcanvas-cli-'));
  roots.push(root);
  const project = join(root, 'project');
  const runtime = join(root, 'runtime');
  await Promise.all([mkdir(project), mkdir(runtime)]);
  const cli = async (args: string[], input?: unknown, file = false, json = true) => {
    const flags = json ? ['--json'] : [];
    if (input !== undefined) {
      if (file) { const path = join(root, `${randomUUID()}.json`); await writeFile(path, JSON.stringify(input)); flags.push('--input', path); }
      else flags.push('--input', '-');
    }
    return new Promise<{ stdout: string; stderr: string; exitCode: number | null; envelope: any }>((done, reject) => {
      const child = spawn(localBin ? resolve('node_modules/.bin/designcanvas-cli') : process.execPath, [...(localBin ? [] : [bin]), ...args, ...flags], { cwd: project, env: { ...process.env, DESIGNCANVAS_RUNTIME_ROOT: runtime, ...(options.fakeOrca ? { DESIGNCANVAS_EXPORT_BACKEND: 'orca', ORCA_CLI_COMMAND: resolve('packages/cli/test/fixtures/fake-orca.mjs'), FAKE_ORCA_LOG: join(root, 'orca.log'), FAKE_ORCA_MODE: 'export', FAKE_ORCA_PROJECT: project } : {}) }, stdio: ['pipe', 'pipe', 'pipe'] });
      let stdout = ''; let stderr = '';
      child.stdout.on('data', chunk => { stdout += String(chunk); });
      child.stderr.on('data', chunk => { stderr += String(chunk); });
      child.on('error', reject);
      child.stdin.on('error', error => { if (!('code' in error) || error.code !== 'EPIPE') reject(error); });
      child.on('close', exitCode => { let envelope: unknown; try { envelope = JSON.parse(stdout); } catch { envelope = undefined; } done({ stdout, stderr, exitCode, envelope }); });
      child.stdin.end(input === undefined || file ? '' : JSON.stringify(input));
    });
  };
  return { root, project, runtime, cli };
}
