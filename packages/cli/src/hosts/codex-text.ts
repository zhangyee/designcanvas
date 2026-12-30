import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { DesignCanvasError } from '@designcanvas/core';

function executable(browser: 'orca' | 'codex') {
  if (browser === 'codex') {
    for (const app of ['ChatGPT', 'Codex']) {
      const path = '/Applications/' + app + '.app/Contents/Resources/codex-cli/bin/codex';
      if (existsSync(path)) return path;
    }
  }
  return 'codex';
}

const invalid = (message: string) => new DesignCanvasError('DRAW_MODEL_FAILED', message);

export async function* codexText(browser: 'orca' | 'codex', prompt: string, signal?: AbortSignal) {
  signal?.throwIfAborted();
  const cwd = await mkdtemp(join(tmpdir(), 'designcanvas-draw-'));
  const child = spawn(executable(browser), ['app-server', '--listen', 'stdio://'], {
    cwd, stdio: ['pipe', 'pipe', 'ignore'], shell: false,
  });
  let stopped = false;
  const stop = () => {
    stopped = true;
    child.stdin.end();
    if (child.exitCode === null && !child.killed) child.kill();
  };
  const timeout = setTimeout(stop, 150_000);
  signal?.addEventListener('abort', stop, { once: true });
  child.once('error', stop);
  child.stdin.on('error', stop);
  const send = (method: string, params: object, id?: number) => child.stdin.write(JSON.stringify({ method, params, id }) + '\n');
  let threadId: string | undefined, turnId: string | undefined, itemId: string | undefined;
  let text = '', verified = false;
  try {
    signal?.throwIfAborted();
    const messages = createInterface({ input: child.stdout, crlfDelay: Infinity });
    send('initialize', { clientInfo: { name: 'designcanvas', title: 'DesignCanvas', version: '0.1.0' }, capabilities: { experimentalApi: true } }, 1);
    for await (const line of messages) {
      if (stopped) break;
      const { id, method, params, result, error } = JSON.parse(line);
      if (error || (method && id != null)) throw invalid('Codex rejected the request or requested additional capabilities');
      if (id === 1) {
        send('initialized', {});
        send('thread/start', {
          cwd, ephemeral: true, environments: [], sandbox: 'read-only', approvalPolicy: 'never',
          baseInstructions: 'Text-only drawing data generator. Never use tools, run commands, or access files. Output only the requested records.',
          config: { web_search: 'disabled' },
        }, 2);
      } else if (id === 2) {
        threadId = result.thread.id;
        send('turn/start', { threadId, input: [{ type: 'text', text: prompt }], effort: 'low' }, 3);
      } else if (id === 3) {
        turnId = result.turn.id;
      } else if (threadId && params?.threadId === threadId) {
        if (method === 'turn/completed' && params.turn.id === turnId) {
          if (params.turn.status !== 'completed' || !verified) throw invalid('Drawing turn did not finish cleanly');
          return;
        }
        if (!turnId || params.turnId !== turnId) continue;
        if (method === 'item/started' && !['userMessage', 'agentMessage', 'reasoning'].includes(params.item.type)) {
          throw invalid('Only text output is supported');
        }
        if (method === 'item/agentMessage/delta') {
          itemId ??= params.itemId;
          if (verified || itemId !== params.itemId || typeof params.delta !== 'string') throw invalid('Unexpected drawing stream');
          text += params.delta;
          if (text.length > 2097152) throw invalid('Drawing stream too large');
          yield params.delta as string;
        }
        if (method === 'item/completed' && params.item.type === 'agentMessage') {
          if (!text || params.item.id !== itemId || params.item.text !== text || params.item.phase === 'commentary') throw invalid('Final output differs from preview');
          verified = true;
        }
      }
    }
    signal?.throwIfAborted();
    throw invalid('Local Codex stream unavailable, interrupted or timed out');
  } finally {
    clearTimeout(timeout);
    signal?.removeEventListener('abort', stop);
    stop();
    await rm(cwd, { recursive: true, force: true });
  }
}
