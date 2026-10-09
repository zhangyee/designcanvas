import type { JsonValue } from './schema.js';

export interface ErrorOptions {
  retryable?: boolean;
  details?: JsonValue;
}

export class DesignCanvasError extends Error {
  readonly code: string;
  readonly retryable: boolean;
  readonly details?: JsonValue;

  constructor(code: string, message: string, options: ErrorOptions = {}) {
    super(message);
    this.name = 'DesignCanvasError';
    this.code = code;
    this.retryable = options.retryable ?? false;
    if (options.details !== undefined) this.details = options.details;
  }
}
