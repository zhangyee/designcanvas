import { clearScreenDown, cursorTo, moveCursor } from 'node:readline';
import type { ReadStream, WriteStream } from 'node:tty';
import { DesignCanvasError, type TaskReadView } from '@designcanvas/core';
import { clipped, taskLabels, terminalText } from './human-output.js';

export function interactiveTerminal(input: Pick<ReadStream, 'isTTY'>, output: Pick<WriteStream, 'isTTY'>, env: NodeJS.ProcessEnv): boolean {
  const unattended = ['CI', 'CONTINUOUS_INTEGRATION', 'BUILD_NUMBER', 'RUN_ID', 'TF_BUILD', 'GITHUB_ACTIONS', 'BUILDKITE', 'JENKINS_URL', 'CODEX_THREAD_ID', 'CODEX_SESSION_ID', 'CODEX_CI', 'CODEX_SANDBOX', 'CLAUDECODE', 'CLAUDE_CODE', 'CLAUDE_CODE_ENTRYPOINT', 'CURSOR_AGENT', 'CURSOR_TRACE_ID', 'DESIGNCANVAS_SKILL_ENTRY'];
  return input.isTTY === true && output.isTTY === true && !unattended.some(key => env[key] !== undefined && env[key] !== '');
}

/** The caller reads tasks before invoking this function; no service or host work happens here. */
export async function pickTask(tasks: TaskReadView[], input: ReadStream = process.stdin, output: WriteStream = process.stdout): Promise<string | null> {
  if (tasks.length < 2) return tasks[0]?.taskId ?? null;
  const labels = taskLabels(tasks);
  // Keep the listing-unique identifier and a useful part of the name visible.
  const widthError = () => (output.columns || 80) - 1 < labels[0]!.length + 4 + 8
    ? new DesignCanvasError('TERMINAL_TOO_NARROW', 'Resize the terminal or use designcanvas-cli open --task <task-uuid> with a full UUID from task list --json.')
    : undefined;
  const initialWidthError = widthError();
  if (initialWidthError) throw initialWidthError;
  let index = 0, renderedLines = 0, pending = '', escapeTimer: NodeJS.Timeout | undefined;
  const wasRaw = input.isRaw, wasFlowing = input.readableFlowing === true;
  const names = tasks.map(task => terminalText(task.name));
  const draw = () => {
    const width = Math.max(1, (output.columns || 80) - 1);
    const count = Math.min(tasks.length, Math.max(1, (output.rows || 24) - 3));
    const start = Math.min(Math.max(0, index - Math.floor(count / 2)), tasks.length - count);
    if (renderedLines) { moveCursor(output, 0, -renderedLines); cursorTo(output, 0); clearScreenDown(output); }
    output.write(clipped('Choose a task (↑/↓, Enter; Escape/Ctrl-C cancels)', width) + '\n');
    for (let row = start; row < start + count; row++) output.write(clipped(`${row === index ? '›' : ' '} ${labels[row]}  ${names[row]}`, width) + '\n');
    renderedLines = count + 1;
  };
  return new Promise((resolve, reject) => {
    let settled = false;
    const finish = (taskId: string | null, error?: Error) => {
      if (settled) return; settled = true;
      clearTimeout(escapeTimer);
      input.removeListener('data', onData); input.removeListener('end', onEnd); input.removeListener('close', onEnd); input.removeListener('error', onError);
      output.removeListener('error', onError); process.removeListener('SIGINT', onInterrupt);
      try {
        input.setRawMode(wasRaw);
        if (!wasFlowing) input.pause();
        output.write('\x1b[?25h');
      } catch (cleanupError) { error ??= cleanupError instanceof Error ? cleanupError : new Error('Could not restore terminal'); }
      if (error) reject(error); else resolve(taskId);
    };
    const onEnd = () => finish(null);
    const onError = (error: Error) => finish(null, error);
    const onInterrupt = () => finish(null);
    const onData = (chunk: Buffer | string) => {
      clearTimeout(escapeTimer); pending += chunk.toString();
      while (pending.length && !settled) {
        if (pending.startsWith('\x1b[A') || pending.startsWith('\x1b[B')) {
          const error = widthError();
          if (error) { finish(null, error); break; }
          index = (index + (pending[2] === 'A' ? tasks.length - 1 : 1)) % tasks.length;
          pending = pending.slice(3); draw();
        } else if (pending === '\x1b' || pending === '\x1b[') {
          escapeTimer = setTimeout(() => finish(null), 50); break;
        } else {
          const key = pending[0]; pending = pending.slice(1);
          if (key === '\r' || key === '\n') {
            const error = widthError();
            finish(error ? null : tasks[index]!.taskId, error);
          }
          else if (key === '\x1b' || key === '\x03' || key === '\x04') finish(null);
        }
      }
    };
    input.on('data', onData); input.once('end', onEnd); input.once('close', onEnd); input.once('error', onError);
    output.once('error', onError); process.once('SIGINT', onInterrupt);
    try { input.setRawMode(true); output.write('\x1b[?25l'); draw(); input.resume(); }
    catch (error) { finish(null, error instanceof Error ? error : new Error('Could not read terminal')); }
  });
}
