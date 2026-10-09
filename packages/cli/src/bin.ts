import { emitFailure, emitSuccess, parseArguments, readInput } from './io.js';
import { executeOffline } from './offline-client.js';

let json = process.argv.slice(2).includes('--json');
try {
  const args = parseArguments(process.argv.slice(2)); json = args.json;
  const data = await executeOffline(args.command, await readInput(args.input), args.projectRoot);
  emitSuccess(data, json);
} catch (error) { emitFailure(error, json); process.exitCode = 1; }
