import { spawn } from 'node:child_process';
import { once } from 'node:events';
import type { ProjectContext } from '../src/index.js';

const testLoader = `data:text/javascript,${encodeURIComponent(`
  export function resolve(specifier, context, next) {
    if (specifier.startsWith('./') && specifier.endsWith('.js') && context.parentURL?.includes('/packages/core/src/')) {
      return next(specifier.slice(0, -3) + '.ts', context);
    }
    return next(specifier, context);
  }
`)}`;

export function child(project: ProjectContext, body: string, restrictBootId = false) {
  const source = new URL('../src/index.ts', import.meta.url).href;
  const preamble = `
    import { register } from 'node:module';
    register(${JSON.stringify(testLoader)});
    const core = await import(${JSON.stringify(source)});
    const project = core.openProject(${JSON.stringify(project.root)}, { runtimeRoot: ${JSON.stringify(project.runtimeRoot)} });
  `;
  const args = ['--experimental-strip-types', '--input-type=module', '-e', preamble + body];
  if (restrictBootId) args.unshift('-p', '(version 1)(allow default)(deny sysctl-read (sysctl-name "kern.bootsessionuuid"))', globalThis.process.execPath);
  const process = spawn(restrictBootId ? '/usr/bin/sandbox-exec' : globalThis.process.execPath, args, { stdio: ['ignore', 'pipe', 'pipe', 'ipc'] });
  let stdout = ''; let stderr = '';
  process.stdout!.on('data', chunk => { stdout += String(chunk); });
  process.stderr!.on('data', chunk => { stderr += String(chunk); });
  const exited = once(process, 'close').then(([code, signal]) => ({ code, signal, stdout, stderr }));
  return { process, exited };
}
