import { spawn } from 'node:child_process';
import { once } from 'node:events';
import type { ProjectContext } from '../src/index.js';

export function child(project: ProjectContext, body: string) {
  const source = new URL('../src/index.ts', import.meta.url).href;
  const preamble = `import {registerHooks} from 'node:module'; registerHooks({resolve(specifier, context, next) { if (specifier.startsWith('./') && specifier.endsWith('.js') && context.parentURL?.includes('/packages/core/src/')) return next(specifier.slice(0,-3)+'.ts',context); return next(specifier,context); }}); const core = await import(${JSON.stringify(source)}); const project = core.openProject(${JSON.stringify(project.root)}, {runtimeRoot: ${JSON.stringify(project.runtimeRoot)}});`;
  const process = spawn(globalThis.process.execPath, ['--experimental-strip-types', '--input-type=module', '-e', preamble + body], { stdio: ['ignore', 'pipe', 'pipe', 'ipc'] });
  let stdout = ''; let stderr = '';
  process.stdout!.on('data', chunk => { stdout += String(chunk); });
  process.stderr!.on('data', chunk => { stderr += String(chunk); });
  const exited = once(process, 'exit').then(([code, signal]) => ({ code, signal, stdout, stderr }));
  return { process, exited };
}
