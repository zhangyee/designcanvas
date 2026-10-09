import { expect, it } from 'vitest';
import { DesignCanvasError } from '../../core/src/index.js';
import { successEnvelope, toEnvelope } from '../src/envelope.js';

it('maps a conflict to one JSON envelope with actionable details and no stack', () => {
  const error = new DesignCanvasError('REVISION_CONFLICT', 'Target changed', { retryable: true, details: { currentRevision: 43, paths: ['artboards/a/nodes/n/style/color'], context: { artboardId: 'a', nodeId: 'n' } } });
  expect(JSON.parse(JSON.stringify(toEnvelope(error)))).toEqual({ schemaVersion: 1, ok: false, error: { code: 'REVISION_CONFLICT', message: 'Target changed', retryable: true, details: { currentRevision: 43, paths: ['artboards/a/nodes/n/style/color'], context: { artboardId: 'a', nodeId: 'n' } } } });
});
it('does not leak unknown exceptions or non-JSON thrown values', () => {
  for (const error of [new Error('secret /private/token'), undefined, { stack: 'secret' }]) expect(toEnvelope(error)).toEqual({ schemaVersion: 1, ok: false, error: { code: 'INTERNAL_ERROR', message: 'An unexpected error occurred', retryable: false } });
});
it('omits absent details and preserves successful typed results', () => {
  expect(toEnvelope(new DesignCanvasError('INVALID_INPUT', 'Invalid input')).error).toEqual({ code: 'INVALID_INPUT', message: 'Invalid input', retryable: false });
  expect(successEnvelope({ taskRevision: 42 })).toEqual({ schemaVersion: 1, ok: true, data: { taskRevision: 42 } });
});

it('rejects missing command results instead of serializing success without required data', () => {
  expect(() => successEnvelope(undefined)).toThrowError(expect.objectContaining({ code: 'INTERNAL_ERROR' }));
  expect(JSON.parse(JSON.stringify(successEnvelope(null)))).toEqual({ schemaVersion: 1, ok: true, data: null });
});
