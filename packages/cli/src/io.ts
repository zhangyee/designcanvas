import { readFile } from 'node:fs/promises';
import { DesignCanvasError } from '@designcanvas/core';
import { z } from 'zod';
import { successEnvelope, toEnvelope } from './envelope.js';

export interface Arguments { command: string; json: boolean; input?: string; projectRoot: string }
export function parseArguments(args: string[]): Arguments {
  const words: string[] = []; let json = false; let input: string | undefined; let projectRoot = process.cwd();
  const seen = new Set<string>();
  for (let index = 0; index < args.length; index++) {
    const arg = args[index]!;
    if (arg.startsWith('--')) {
      if (seen.has(arg)) throw new DesignCanvasError('INVALID_ARGUMENTS', `Duplicate option: ${arg}`);
      seen.add(arg);
      if (arg === '--json') json = true;
      else if (arg === '--input' || arg === '--project') {
        const value = args[++index];
        if (!value || value.startsWith('--')) throw new DesignCanvasError('INVALID_ARGUMENTS', `${arg} requires a value`);
        if (arg === '--input') input = value; else projectRoot = value;
      } else throw new DesignCanvasError('INVALID_ARGUMENTS', `Unknown option: ${arg}`);
    } else if (arg.startsWith('-')) throw new DesignCanvasError('INVALID_ARGUMENTS', `Unknown option: ${arg}`);
    else words.push(arg);
  }
  return { command: words.join(' '), json, projectRoot, ...(input === undefined ? {} : { input }) };
}

export async function readInput(path?: string): Promise<unknown> {
  if (path === undefined) return { schemaVersion: 1 };
  let contents: string;
  if (path === '-') {
    const chunks: Buffer[] = []; for await (const chunk of process.stdin) chunks.push(Buffer.from(chunk));
    contents = Buffer.concat(chunks).toString('utf8');
  } else {
    try { contents = await readFile(path, 'utf8'); }
    catch { throw new DesignCanvasError('INPUT_NOT_FOUND', 'Input file could not be read'); }
  }
  try { return JSON.parse(contents); }
  catch { throw new DesignCanvasError('INVALID_JSON', 'Input must contain one valid JSON value'); }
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
