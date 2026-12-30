import { drawStream } from './draw-stream.js';
import { emitFailure, emitSuccess, parseArguments, readInput, withTaskArgument } from './io.js';
import { presentComments } from './commands/comments.js';
import { execute } from './server-client.js';
import { DesignCanvasError, disposePreparedAssets, openProject, type TaskReadView } from '@designcanvas/core';
import { startServer, stopServer } from '../../server/src/index.js';
import { humanFailure, humanOpen, taskTable } from './human-output.js';
import { resolveOpenInput } from './human-open.js';
import { commandHelp } from './help.js';
import { materializeLocalSkill } from './bootstrap.js';
import type { OpenResult } from './commands/server.js';

let humanCommand = process.argv[2] === 'open' || process.argv[2] === 'task' && process.argv[3] === 'list';
let json = process.argv.slice(2).includes('--json');
if (process.argv[2] === '__serve' && process.send) {
  const project = openProject(process.argv[3]!);
  try {
    await startServer(project);
    process.send({ ready: true });
    for (const signal of ['SIGTERM', 'SIGINT'] as const) process.on(signal, () => { void stopServer(project); });
  } catch (error) {
    if (!(error instanceof DesignCanvasError)) throw error;
    process.exitCode = 1;
    process.send({ ready: false, code: error.code, message: error.message, retryable: error.retryable });
  }
} else if (process.argv.length === 3 && process.argv[2] === '__materialize-skill') {
  try {
    const { root } = await materializeLocalSkill();
    process.stdout.write(JSON.stringify(root) + '\n');
  } catch (error) {
    emitFailure(error, true);
    process.exitCode = 1;
  }
} else try {
  const args = parseArguments(process.argv.slice(2)); json = args.json;
  humanCommand = args.command === 'open' || args.command === 'task list';
  if (args.help) {
    const help = commandHelp(args.command);
    if (json) emitSuccess({ command: args.command || null, help }, true);
    else process.stdout.write(help);
  } else if (args.command === 'draw stream' || args.command === 'draw generate') {
    await drawStream(args);
  } else {
    if (args.command === 'feedback show' && !json) throw new DesignCanvasError('INVALID_ARGUMENTS', 'Use feedback show --json to read a private feedback batch');
    const input = await readInput(args.input, { projectRoot: args.projectRoot, command: args.command });
    try {
      const commandInput = args.command === 'open' ? await resolveOpenInput(args, input) : withTaskArgument(input, args.taskId);
      if (args.command !== 'open' || commandInput !== null) {
        const result = presentComments(args.command, await execute(args.command, commandInput, args.projectRoot), json);
        if (!json && args.command === 'task list') process.stdout.write(taskTable(result as TaskReadView[], process.stdout.columns));
        else if (!json && args.command === 'open') process.stdout.write(humanOpen(result as OpenResult));
        else emitSuccess(result, json);
      }
    } finally { await disposePreparedAssets(input); }
  }
} catch (error) {
  if (!json && humanCommand) process.stderr.write(humanFailure(error));
  else emitFailure(error, json);
  process.exitCode = 1;
}
