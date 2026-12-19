import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import { DesignCanvasError, MAX_JSON_INPUT_BYTES, UuidSchema, openProject, parseJsonStream } from '@designcanvas/core';
import { z } from 'zod';
import { successEnvelope, toEnvelope } from './envelope.js';

export interface Arguments { command: string; json: boolean; input?: string; projectRoot: string; taskId?: string; openFlagTaskId?: string; help?: true }

function openTaskId(value: string): boolean {
  if (UuidSchema.safeParse(value).success) return true;
  return value.length >= 8 && value.length < 36 && [...value].every((character, index) =>
    [8, 13, 18, 23].includes(index) ? character === '-' : /^[0-9a-f]$/i.test(character));
}
export function parseArguments(args: string[]): Arguments {
  const words: string[] = []; let json = false; let input: string | undefined; let projectRoot = process.cwd();
  let taskId: string | undefined;
  let help = args.length === 0;
  const seen = new Set<string>();
  for (let index = 0; index < args.length; index++) {
    const arg = args[index]!;
    if (arg === '-h' || arg === '--help') {
      if (help) throw new DesignCanvasError('INVALID_ARGUMENTS', 'Duplicate option: --help');
      help = true;
    } else if (arg.startsWith('--')) {
      if (seen.has(arg)) throw new DesignCanvasError('INVALID_ARGUMENTS', `Duplicate option: ${arg}`);
      seen.add(arg);
      if (arg === '--json') json = true;
      else if (arg === '--input' || arg === '--project' || arg === '--task') {
        const value = args[++index];
        if (!value || value.startsWith('--')) throw new DesignCanvasError('INVALID_ARGUMENTS', `${arg} requires a value`);
        if (arg === '--input') input = value;
        else if (arg === '--project') projectRoot = value;
        else taskId = value;
      } else throw new DesignCanvasError('INVALID_ARGUMENTS', 'Unknown option. Run designcanvas-cli --help for available options.');
    } else if (arg.startsWith('-')) throw new DesignCanvasError('INVALID_ARGUMENTS', 'Unknown option. Run designcanvas-cli --help for available options.');
    else words.push(arg);
  }
  if (words[0] === 'help') {
    words.shift();
    help = true;
  }
  let command = words.join(' ');
  let openFlagTaskId: string | undefined;
  if (taskId !== undefined && !(words[0] === 'open' ? openTaskId(taskId) : UuidSchema.safeParse(taskId).success)) {
    throw new DesignCanvasError('INVALID_ARGUMENTS', words[0] === 'open' ? 'open --task requires a full task UUID or canonical UUID prefix of at least 8 characters.' : '--task requires a task UUID');
  }
  if (words[0] === 'open' && words.length > 1) {
    if (words.length !== 2 || !openTaskId(words[1]!)) throw new DesignCanvasError('INVALID_ARGUMENTS', 'open accepts one full task UUID or canonical UUID prefix of at least 8 characters. Use designcanvas-cli open <task-id> or open --task <task-id>.');
    if (taskId !== undefined && taskId !== words[1]) {
      if (UuidSchema.safeParse(taskId).success && UuidSchema.safeParse(words[1]).success) throw new DesignCanvasError('INVALID_ARGUMENTS', 'open UUID and --task must agree. Use designcanvas-cli open <task-uuid> or open --task <task-uuid>.');
      openFlagTaskId = taskId;
    }
    taskId = words[1];
    command = 'open';
  }
  return { command, json, projectRoot, ...(input === undefined ? {} : { input }), ...(taskId === undefined ? {} : { taskId }), ...(openFlagTaskId === undefined ? {} : { openFlagTaskId }), ...(help ? { help: true } : {}) };
}

export function withTaskArgument(input: unknown, taskId?: string): unknown {
  if (taskId === undefined) return input;
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new DesignCanvasError('INVALID_INPUT', 'Task input must be an object');
  if ('taskId' in input && input.taskId !== taskId) throw new DesignCanvasError('INVALID_INPUT', '--task and input taskId must agree');
  // Keep prepared-asset identities intact; no deep clone or JSON buffering.
  return { ...input, taskId };
}

export async function readInput(path?: string, options: { projectRoot?: string; command?: string } = {}): Promise<unknown> {
  if (path === undefined) return { schemaVersion: 1 };
  if (path !== '-') { let size: number; try { size = (await stat(path)).size; } catch { throw new DesignCanvasError('INPUT_NOT_FOUND', 'Input file could not be read'); } if (size > MAX_JSON_INPUT_BYTES) throw new DesignCanvasError('INPUT_TOO_LARGE', 'JSON input exceeds the bounded transaction transport size'); }
  const project = options.command === 'transaction apply' && options.projectRoot ? openProject(options.projectRoot) : undefined;
  return parseJsonStream(path === '-' ? process.stdin : createReadStream(path, { highWaterMark: 64 * 1024 }), project);
}

export function parseInput<S extends z.ZodTypeAny>(schema: S, input: unknown): z.output<S> {
  if (input !== null && typeof input === 'object' && 'schemaVersion' in input && typeof input.schemaVersion === 'number' && input.schemaVersion > 1) throw new DesignCanvasError('SCHEMA_TOO_NEW', 'Input schema is newer than this version of DesignCanvas');
  const parsed = schema.safeParse(input);
  if (!parsed.success) throw new DesignCanvasError('INVALID_INPUT', 'Input does not match the command schema', { details: { issues: parsed.error.issues.map(issue => ({ path: issue.path.map(String).join('.'), message: issue.message })) } });
  return parsed.data;
}

export function emitSuccess(data: unknown, json: boolean): void {
  process.stdout.write(`${JSON.stringify(successEnvelope(data), null, json ? undefined : 2)}\n`);
}
export function emitFailure(error: unknown, json: boolean): void {
  const envelope = toEnvelope(error);
  process.stdout.write(`${JSON.stringify(envelope, null, json ? undefined : 2)}\n`);
  process.stderr.write(`${envelope.error.code}: ${envelope.error.message}\n`);
}
