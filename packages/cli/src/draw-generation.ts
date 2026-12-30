import { z } from 'zod';
import { DesignCanvasError, drawingCount, DrawingRegionsSchema, UuidSchema } from '@designcanvas/core';
import { parseInput } from './io.js';
import { codexText } from './hosts/codex-text.js';

const schema = z.object({
  schemaVersion: z.literal(1), baseTaskRevision: z.number().int().nonnegative(), artboardId: UuidSchema,
  browser: z.enum(['orca', 'codex']), prompt: z.string().trim().min(1).max(32768),
  templates: z.record(z.string().regex(/^[a-z][a-z0-9_-]{0,39}$/), z.string().min(1).max(16384)).optional(),
  regions: DrawingRegionsSchema.optional(),
  expectedCount: z.number().int().min(1).max(128).optional(),
}).strict();

const failure = (reason: string) => new DesignCanvasError('DRAW_INVALID_OUTPUT', reason);
const escape = (value: string | number) => String(value).replaceAll('&', '&amp;').replaceAll('<', '&lt;')
  .replaceAll('>', '&gt;').replaceAll('"', '&quot;').replaceAll("'", '&#39;');

function expand(line: string, templates: Map<string, string>) {
  if (!templates.size) {
    if (!/^<div[ >]/i.test(line) || !/<\/div>$/i.test(line)) throw failure('Expected a complete div on each line');
    return line;
  }
  let entry: unknown;
  try { entry = JSON.parse(line); } catch { throw failure('Malformed drawing record'); }
  if (!Array.isArray(entry) || typeof entry[0] !== 'string') throw failure('Expected a template record');
  const [name, ...args] = entry;
  const template = templates.get(name);
  if (!template || args.some(arg => typeof arg !== 'string' && !Number.isFinite(arg))) throw failure('Invalid template or argument');
  const used = new Set<number>();
  let size = template.length;
  const html = template.replace(/\{(\d+)\}/g, (_, key: string) => {
    const index = Number(key);
    if (index >= args.length) throw failure('Missing template argument');
    used.add(index);
    const value = escape(args[index]);
    size += value.length;
    if (size > 131072) throw failure('Expanded element too large');
    return value;
  });
  if (used.size !== args.length) throw failure('Unused template argument');
  return html;
}

export async function* generateDrawing(input: unknown, model = codexText, signal?: AbortSignal) {
  const { prompt, browser, expectedCount: requested, templates, ...header } = parseInput(schema, input);
  const expectedCount = drawingCount(header.regions, requested);
  const library = new Map(Object.entries(templates ?? {}));
  if (library.has('end') || library.size > 64) throw failure('Use up to 64 templates, excluding the reserved name end');
  const format = library.size
    ? 'Each line is a JSON array [templateName, ...values]. Only strings and numbers. Templates in slot order starting at {0}: ' + JSON.stringify(templates)
    : 'Each line is a complete single HTML div including its closing </div>. Inline styles only, no scripts, document, URLs or stylesheets.';
  const instructions = [
    'Return only the new design elements, one per physical line, in visual drawing order. No prose or markdown.',
    format, prompt, expectedCount ? 'Exactly ' + expectedCount + ' elements.' : 'Between 1 and 128 elements.',
    ...(header.regions ? ['Follow these regions in order in artboard pixels, using the given number of blocks per region: ' + JSON.stringify(header.regions)] : []),
    'After all elements write ["end"] on its own final line.',
  ].join('\n');
  if (instructions.length > 65536) throw failure('Drawing prompt too large');
  yield { ...header, expectedCount };
  let pending = '', count = 0, ended = false;
  for await (const delta of model(browser, instructions, signal)) {
    pending += delta;
    const lines = pending.split('\n');
    pending = lines.pop()!;
    if (pending.length > 131072) throw failure('Drawing record too long');
    for (const raw of lines) {
      const line = raw.trim();
      if (!line) continue;
      if (ended) throw failure('Unexpected content after drawing end');
      if (/^\[\s*"end"\s*\]$/.test(line)) { ended = true; continue; }
      if (++count > (expectedCount ?? 128)) throw failure('Too many elements');
      yield { html: expand(line, library) };
    }
  }
  if (pending.trim()) {
    if (ended || !/^\[\s*"end"\s*\]$/.test(pending.trim())) throw failure('Incomplete drawing');
    ended = true;
  }
  if (!ended || !count || (expectedCount && count !== expectedCount)) throw failure('Missing elements or drawing end');
  signal?.throwIfAborted();
  yield { finish: true };
}
