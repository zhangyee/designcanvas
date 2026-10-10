import { Tokenizer, TokenParser } from '@streamparser/json';
import { open } from 'node:fs/promises';
import { constants } from 'node:fs';
import { DesignCanvasError } from './errors.js';
import { assetSinkFactory, isPreparedAsset, preparedAssetInfo } from './asset-input.js';
import type { AssetSink } from './asset-input.js';
import type { ProjectContext } from './project.js';
import { MAX_BASE64_CHUNK_BYTES, MAX_JSON_DEPTH, MAX_JSON_INPUT_BYTES } from './input-limits.js';

/** Bounded streaming parser. Binary chunks are decoded/hash-staged as they arrive,
 * then replaced with an unforgeable in-process handle; they never accumulate in JSON. */
export async function parseJsonStream(source: AsyncIterable<Uint8Array>, project?: ProjectContext, observer: { onAssetChunk?: (retainedSlots: number) => void } = {}): Promise<unknown> {
  const factory = project ? await assetSinkFactory(project) : undefined;
  const tokenizer = new Tokenizer({ stringBufferSize: 64 * 1024, numberBufferSize: 4096 }); const parser = new TokenParser();
  const sinks = new Map<object, AssetSink>(); const allSinks = new Set<AssetSink>(); const keys = new WeakMap<object, Set<string>>(); let output: unknown;
  let total = 0; let inString = false; let escaped = false; let stringBytes = 0; let depth = 0;
  tokenizer.onToken = token => { parser.write(token); };
  tokenizer.onEnd = () => { if (!parser.isEnded) parser.end(); };
  parser.onValue = ({ value, key, parent, stack }) => {
    if (parent && typeof key === 'string') {
      const seen = keys.get(parent) ?? new Set<string>(); keys.set(parent, seen);
      if (seen.has(key) || ['__proto__', 'prototype', 'constructor'].includes(key)) throw new DesignCanvasError('INVALID_JSON', 'Duplicate or unsafe JSON keys are not accepted'); seen.add(key);
    }
    const path = [...stack.slice(1).map(item => item.key), key];
    const base = path[0] === 'input' ? 1 : 0;
    const isData = path[base] === 'operations' && typeof path[base + 1] === 'number' && path[base + 2] === 'data';
    if (factory && isData && parent) {
      if (path.length === base + 4) {
        if (!Array.isArray(parent) || typeof value !== 'string') throw new DesignCanvasError('INVALID_ASSET_ENCODING', 'Asset chunks must be a flat array of base64 strings');
        const sink = sinks.get(parent) ?? factory(); sinks.set(parent, sink); allSinks.add(sink); sink.append(value);
        // TokenParser tracks the logical index/member count independently. Drop
        // the slot itself, not just its text: millions of tiny chunks must not
        // become millions of retained array entries or a Zod clone later.
        parent.length = 0; observer.onAssetChunk?.(parent.length);
      } else if (path.length === base + 3) {
        const sink = Array.isArray(value) ? sinks.get(value) : typeof value === 'string' ? factory() : undefined;
        if (!sink) throw new DesignCanvasError('INVALID_ASSET_ENCODING', 'Asset input requires base64 bytes, never paths or prepared handles');
        allSinks.add(sink); if (typeof value === 'string') sink.append(value);
        (parent as Record<string, unknown>)[key as string] = sink.finish();
      }
    }
    if (!stack.length) output = value;
  };
  try {
    for await (const chunk of source) {
      total += chunk.byteLength; if (total > MAX_JSON_INPUT_BYTES) throw new DesignCanvasError('INPUT_TOO_LARGE', 'JSON input exceeds the bounded transaction transport size');
      // Bound each token and nesting before the parser can allocate its value.
      for (const byte of chunk) {
        if (inString) {
          if (!escaped && byte === 34) { inString = false; stringBytes = 0; continue; }
          if (++stringBytes > MAX_BASE64_CHUNK_BYTES) throw new DesignCanvasError('INPUT_TOO_LARGE', 'Split large base64 data into chunks no larger than 32 MiB');
          if (escaped) escaped = false; else if (byte === 92) escaped = true; else if (byte === 34) { inString = false; stringBytes = 0; }
        } else if (byte === 34) { inString = true; stringBytes = 0; }
        else if (byte === 123 || byte === 91) { if (++depth > MAX_JSON_DEPTH) throw new DesignCanvasError('INPUT_TOO_DEEP', 'JSON input nesting exceeds the safe parser depth'); }
        else if (byte === 125 || byte === 93) depth--;
      }
      tokenizer.write(chunk);
    }
    if (!tokenizer.isEnded) tokenizer.end();
    if (output === undefined) throw new DesignCanvasError('INVALID_JSON', 'Input must contain one valid JSON value');
    return output;
  } catch (error) {
    for (const sink of allSinks) await sink.dispose();
    if (error instanceof DesignCanvasError) throw error;
    throw new DesignCanvasError('INVALID_JSON', 'Input must contain one valid JSON value');
  }
}

/** Encode one JSON value incrementally, re-encoding prepared bytes as independent
 * chunks for the authenticated online path. No whole-body stringify or concat. */
export async function* encodeJsonStream(value: unknown, project: ProjectContext): AsyncGenerator<Uint8Array> {
  if (isPreparedAsset(value)) {
    const info = preparedAssetInfo(value, project); const file = await open(info.file, constants.O_RDONLY | constants.O_NOFOLLOW);
    try {
      const stat = await file.stat(); if (!stat.isFile() || stat.dev !== info.device || stat.ino !== info.inode || stat.size !== info.byteLength) throw new DesignCanvasError('INVALID_ASSET_HANDLE', 'Staged input identity changed');
      yield Buffer.from('['); let first = true; const buffer = Buffer.alloc(768 * 1024);
      while (true) { const { bytesRead } = await file.read(buffer); if (!bytesRead) break; yield Buffer.from((first ? '' : ',') + JSON.stringify(buffer.subarray(0, bytesRead).toString('base64'))); first = false; }
      yield Buffer.from(']');
    } finally { await file.close(); }
  } else if (Array.isArray(value)) {
    yield Buffer.from('['); for (let index = 0; index < value.length; index++) { if (index) yield Buffer.from(','); yield* encodeJsonStream(value[index], project); } yield Buffer.from(']');
  } else if (value !== null && typeof value === 'object') {
    yield Buffer.from('{'); let first = true;
    for (const [key, child] of Object.entries(value)) { if (child === undefined) continue; yield Buffer.from((first ? '' : ',') + JSON.stringify(key) + ':'); first = false; yield* encodeJsonStream(child, project); } yield Buffer.from('}');
  } else yield Buffer.from(JSON.stringify(value) ?? 'null');
}
