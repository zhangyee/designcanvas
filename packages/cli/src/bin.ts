import { emitFailure, emitSuccess, parseArguments, readInput, withTaskArgument } from './io.js';
import { presentComments } from './commands/comments.js';
import { execute } from './server-client.js';
import { disposePreparedAssets, openProject, type TaskReadView } from '@designcanvas/core';
import { startServer, stopServer } from '../../server/src/index.js';
import { humanFailure, humanOpen, taskTable } from './human-output.js';
import { resolveOpenInput } from './human-open.js';
import { commandHelp } from './help.js';
import type { OpenResult } from './commands/server.js';

// Retain readable errors even when malformed flags prevent argument parsing.
let humanCommand = process.argv[2] === 'open' || process.argv[2] === 'task' && process.argv[3] === 'list';
let json = process.argv.slice(2).includes('--json');
if (process.argv[2] === '__serve' && process.send) {
  const project = openProject(process.argv[3]!);
  await startServer(project);
  process.send({ ready: true });
  for (const signal of ['SIGTERM', 'SIGINT'] as const) process.on(signal, () => { void stopServer(project); });
} else try {
  const args = parseArguments(process.argv.slice(2)); json = args.json;
  humanCommand = args.command === 'open' || args.command === 'task list';
  if (args.help) {
    const help = commandHelp(args.command);
    if (json) emitSuccess({ command: args.command || null, help }, true);
    else process.stdout.write(help);
  } else {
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
