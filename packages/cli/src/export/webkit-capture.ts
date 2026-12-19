import { spawn } from 'node:child_process';
import { DesignCanvasError } from '@designcanvas/core';
import { executionIdentity } from '../distribution/runtime-identity.js';
import { webkitCaptureExecutable } from '../packaged-assets.js';
import { captureGeometry, validPng, verifyCalibration } from './capture-calibration.js';

type Scale = 1 | 2 | 3 | 0.5 | 0.25;
interface CaptureInput { pageUrl: string; width: number; height: number; scale: Scale; captions?: boolean }
// Base64 must fit a 64M-pixel RGBA PNG, including PNG row filters and framing.
const maximumReply = 432 * 1024 * 1024;
const unavailable = () => new DesignCanvasError('WEBKIT_UNAVAILABLE', 'The packaged WebKit renderer is unavailable. Reinstall the complete DesignCanvas package or Skill.');
const protocolError = () => new DesignCanvasError('EXPORT_FAILED', 'WebKit returned an invalid capture response');
const timedOut = () => new DesignCanvasError('EXPORT_TIMEOUT', 'WebKit capture timed out');

export async function checkWebKitCapture(): Promise<string> {
  try {
    const executable = await webkitCaptureExecutable();
    await executionIdentity();
    return executable.path;
  }
  catch { throw unavailable(); }
}

function startHelper(executable: string) {
  const child = spawn(executable, [], { shell: false, stdio: ['pipe', 'pipe', 'ignore'] });
  let pending: { receive(chunk: Buffer): void; fail(error: DesignCanvasError): void } | undefined;
  let finished = false;
  const closed = new Promise<void>(resolve => child.once('close', () => {
    finished = true;
    pending?.fail(protocolError());
    resolve();
  }));
  child.on('error', () => pending?.fail(unavailable()));
  child.stdin.on('error', () => pending?.fail(protocolError()));
  child.stdout.on('error', () => pending?.fail(protocolError()));
  child.stdout.on('data', (chunk: Buffer) => {
    if (pending) pending.receive(chunk);
    else child.kill('SIGKILL');
  });

  return {
    get finished() { return finished; },
    request(input: CaptureInput, url: string): Promise<unknown> {
      return new Promise((resolve, reject) => {
        let size = 0;
        const chunks: Buffer[] = [];
        const timer = setTimeout(() => stop(timedOut()), 20_000);
        const settle = () => { clearTimeout(timer); pending = undefined; };
        const stop = (error: DesignCanvasError) => { settle(); child.kill('SIGKILL'); reject(error); };
        pending = {
          fail: stop,
          receive(chunk) {
            size += chunk.length;
            if (size > maximumReply) { stop(protocolError()); return; }
            const end = chunk.indexOf(10);
            if (end === -1) { chunks.push(chunk); return; }
            if (end !== chunk.length - 1) { stop(protocolError()); return; }
            chunks.push(chunk.subarray(0, end));
            try {
              const response: unknown = JSON.parse(Buffer.concat(chunks, size - 1).toString('utf8'));
              settle();
              resolve(response);
            } catch { stop(protocolError()); }
          },
        };
        child.stdin.write(JSON.stringify({ url, width: input.width, height: input.height, scale: input.scale, ...(input.captions ? { captions: true } : {}) }) + '\n');
      });
    },
    async close(): Promise<void> {
      if (finished) return;
      child.stdin.end();
      const timer = setTimeout(() => child.kill('SIGKILL'), 2_000);
      try { await closed; } finally { clearTimeout(timer); }
    },
  };
}

function decode(value: unknown, width: number, height: number): { png: Buffer; metrics: unknown } {
  if (!value || typeof value !== 'object' || !('ok' in value)) throw protocolError();
  if (value.ok === false && 'code' in value) {
    if (value.code === 'EXPORT_TIMEOUT') throw timedOut();
    if (value.code === 'CAPTURE_DIMENSIONS_MISMATCH' || value.code === 'CAPTURE_FIDELITY_UNVERIFIED') {
      throw new DesignCanvasError(value.code, 'WebKit could not capture the requested geometry and scale');
    }
    throw new DesignCanvasError('EXPORT_FAILED', 'WebKit could not render the staged design');
  }
  if (value.ok !== true || !('png' in value) || typeof value.png !== 'string' || !value.png.length || value.png.length % 4 || !/^[A-Za-z0-9+/]+={0,2}$/.test(value.png)) throw protocolError();
  const png = Buffer.from(value.png, 'base64');
  if (!validPng(png)) throw new DesignCanvasError('INVALID_SCREENSHOT', 'WebKit returned an invalid PNG');
  if (png.readUInt32BE(16) !== width || png.readUInt32BE(20) !== height) {
    throw new DesignCanvasError('CAPTURE_DIMENSIONS_MISMATCH', 'Captured PNG dimensions do not match the requested artboard');
  }
  return { png, metrics: 'metrics' in value ? value.metrics : undefined };
}

export async function openWebKitCapture() {
  const executable = await checkWebKitCapture();
  let helper: ReturnType<typeof startHelper> | undefined;
  const request = async (input: CaptureInput, url: string) => {
    if (helper?.finished) helper = undefined;
    const current = helper ??= startHelper(executable);
    try { return await current.request(input, url); }
    catch (error) { await current.close(); helper = undefined; throw error; }
  };
  return {
    async capture(input: CaptureInput) {
      const { width, height, scale } = input;
      const pixels = captureGeometry(width, height, scale);
      const calibrationUrl = new URL(`_capture/${width}/${height}/${scale}.html`, new URL('.', input.pageUrl)).href;
      for (let attempt = 0; ; attempt++) {
        try {
          const calibration = decode(await request({ ...input, captions: false }, calibrationUrl), pixels.width, pixels.height);
          verifyCalibration(calibration.png, pixels.width, pixels.height, scale);
          return decode(await request(input, input.pageUrl), pixels.width, pixels.height);
        } catch (error) {
          if (attempt > 0 || !(error instanceof DesignCanvasError) || error.code !== 'EXPORT_TIMEOUT') throw error;
        }
      }
    },
    async close() { await helper?.close(); },
  };
}
