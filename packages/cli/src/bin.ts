import { emitFailure, emitSuccess, parseArguments, readInput, withTaskArgument } from './io.js';
import { presentComments } from './commands/comments.js';
import { execute } from './server-client.js';
import { disposePreparedAssets, openProject } from '@designcanvas/core';
import { startServer, stopServer } from '../../server/src/index.js';

let json = process.argv.slice(2).includes('--json');
if (process.argv[2] === '__serve' && process.send) {
  const project = openProject(process.argv[3]!);
  await startServer(project);
  process.send({ ready: true });
  for (const signal of ['SIGTERM', 'SIGINT'] as const) process.on(signal, () => { void stopServer(project); });
} else try {
  const args = parseArguments(process.argv.slice(2)); json = args.json;
  const input = await readInput(args.input, { projectRoot: args.projectRoot, command: args.command });
  try { emitSuccess(presentComments(args.command, await execute(args.command, withTaskArgument(input, args.taskId), args.projectRoot), json), json); }
  finally { await disposePreparedAssets(input); }
} catch (error) { emitFailure(error, json); process.exitCode = 1; }
