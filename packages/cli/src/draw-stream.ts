import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { DesignCanvasError, DrawingEditSchema, DrawingModeSchema, DrawingRegionsSchema, openProject, UuidSchema } from '@designcanvas/core';
import { getRuntime } from '../../server/src/runtime.js';
import { assertExecutionIdentity, executionIdentity } from './distribution/runtime-identity.js';
import { internalRequest } from './server-client.js';
import { HtmlArtboard } from './commands/artboard.js';
import { generateDrawing } from './draw-generation.js';
import { emitSuccess, parseInput, readInput } from './io.js';
import type { Arguments } from './io.js';
import type { ErrorEnvelope, SuccessEnvelope } from './envelope.js';

const options = z.object({ regions: DrawingRegionsSchema.optional(), schemaVersion: z.literal(1), baseTaskRevision: z.number().int().nonnegative(), expectedCount: z.number().int().min(1).max(128).optional() }).strict();
const header = z.union([
  options.extend({ artboardId: UuidSchema, mode: DrawingModeSchema.optional() }),
  options.extend({ variantId: UuidSchema, artboard: HtmlArtboard }),
]);
const block = z.union([z.object({ edit: DrawingEditSchema }).strict(), z.object({ html: z.string().min(1) }).strict(), z.object({ finish: z.literal(true) }).strict(), z.object({ cancel: z.literal(true) }).strict()]);

function parseRecord(line: string): unknown {
  try { return JSON.parse(line); }
  catch { throw new DesignCanvasError('INVALID_INPUT', 'Expected a JSON drawing record'); }
}

async function* records(input: string) {
  if (input !== '-') yield await readInput(input);
  let pending = '';
  for await (const chunk of process.stdin.setEncoding('utf8')) {
    pending += chunk;
    const lines = pending.split('\n');
    pending = lines.pop()!;
    for (const line of lines) {
      if (line.length > 262144) throw new DesignCanvasError('INPUT_TOO_LARGE', 'Drawing record too large');
      if (line.trim()) yield parseRecord(line);
    }
    if (pending.length > 262144) throw new DesignCanvasError('INPUT_TOO_LARGE', 'Drawing record too large');
  }
  if (pending.trim()) yield parseRecord(pending);
}

export async function drawStream(args: Arguments) {
  const generate = args.command === 'draw generate';
  if (!args.json || !args.taskId || !args.input || (generate && args.input !== '-')) throw new DesignCanvasError('INVALID_ARGUMENTS', 'Use ' + args.command + ' --task <uuid> --input - --json');
  const project = openProject(args.projectRoot);
  const runtime = await getRuntime(project);
  if (!runtime) throw new DesignCanvasError('SERVER_OFFLINE', 'Open Studio before drawing');
  assertExecutionIdentity(runtime, await executionIdentity());
  const drawingId = randomUUID();
  const send = async (type: string, fields: object = {}) => {
    const request = { ...fields, type, taskId: args.taskId, drawingId };
    const response = await internalRequest(project, '/internal/draw', request, runtime);
    const result = await response.json() as SuccessEnvelope<unknown> | ErrorEnvelope;
    if (!result.ok) throw new DesignCanvasError(result.error.code, result.error.message);
    if (!generate || type === 'finish') emitSuccess(result.data, true);
  };
  const controller = new AbortController();
  const cancel = () => {
    controller.abort(new DesignCanvasError('DRAW_CANCELLED', 'Drawing cancelled or superseded. Re-read the board before continuing.'));
    if (!generate) process.stdin.destroy();
  };
  let check: ReturnType<typeof setInterval> | undefined;
  let checking = false;
  let started = false;
  let count = 0;
  try {
    const source = generate ? generateDrawing(await readInput(args.input), undefined, controller.signal) : records(args.input);
    process.once('SIGINT', cancel);
    process.once('SIGTERM', cancel);
    for await (const record of source) {
      controller.signal.throwIfAborted();
      if (!started) {
        const { schemaVersion, ...target } = parseInput(header, record);
        await send('artboard' in target ? 'create' : 'begin', { ...target, continuous: generate });
        started = true;
        check = setInterval(async () => {
          if (checking) return;
          checking = true;
          try {
            const response = await internalRequest(project, '/internal/draw', { type: 'check', taskId: args.taskId, drawingId }, runtime, AbortSignal.timeout(5000));
            const result = await response.json() as SuccessEnvelope<unknown> | ErrorEnvelope;
            if (check !== undefined && !result.ok && result.error.code === 'DRAW_STALE') cancel();
          } catch {}
          finally { checking = false; }
        }, 1500);
        check.unref();
        continue;
      }
      const data = parseInput(block, record);
      if ('html' in data || 'edit' in data) { await send('edit' in data ? 'edit' : 'append', { index: count, ...data }); count++; continue; }
      clearInterval(check);
      check = undefined;
      if ('finish' in data) await send('finish', { count });
      else await send('cancel');
      started = false;
      return;
    }
    controller.signal.throwIfAborted();
    throw new DesignCanvasError('DRAW_INCOMPLETE', 'Stream closed before finish');
  } catch (error) {
    controller.signal.throwIfAborted();
    throw error;
  } finally {
    clearInterval(check);
    check = undefined;
    process.off('SIGINT', cancel);
    process.off('SIGTERM', cancel);
    if (started) await internalRequest(project, '/internal/draw', { type: 'cancel', taskId: args.taskId, drawingId }, runtime).then(response => response.body?.cancel()).catch(() => {});
  }
}
