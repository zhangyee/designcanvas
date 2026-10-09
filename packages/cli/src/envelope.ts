import { DesignCanvasError } from '@designcanvas/core';
import type { JsonValue } from '@designcanvas/core';

export interface SuccessEnvelope<T> {
  schemaVersion: 1;
  ok: true;
  data: T;
}
export interface ErrorEnvelope {
  schemaVersion: 1;
  ok: false;
  error: { code: string; message: string; retryable: boolean; details?: JsonValue };
}

export function successEnvelope<T>(data: T): SuccessEnvelope<T> {
  if (data === undefined) throw new DesignCanvasError('INTERNAL_ERROR', 'Command produced no result');
  return { schemaVersion: 1, ok: true, data };
}

export function toEnvelope(error: unknown): ErrorEnvelope {
  if (!(error instanceof DesignCanvasError)) {
    return { schemaVersion: 1, ok: false, error: { code: 'INTERNAL_ERROR', message: 'An unexpected error occurred', retryable: false } };
  }
  const body: ErrorEnvelope['error'] = { code: error.code, message: error.message, retryable: error.retryable };
  if (error.details !== undefined) body.details = error.details;
  return { schemaVersion: 1, ok: false, error: body };
}
