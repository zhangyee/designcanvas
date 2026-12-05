import { PassThrough } from 'node:stream';
import { expect, it } from 'vitest';
import type { ReadStream, WriteStream } from 'node:tty';
import type { TaskReadView } from '@designcanvas/core';
import { pickTask } from '../src/task-picker.js';

const tasks = Array.from({ length: 30 }, (_, i) => ({ taskId: `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`, name: '中文·Very long 👩🏽‍💻 é '.repeat(10) } as TaskReadView));
function streams() {
  const input = new PassThrough() as unknown as ReadStream;
  const output = new PassThrough() as unknown as WriteStream;
  input.isRaw = false;
  input.setRawMode = (value: boolean) => { input.isRaw = value; return input; };
  Object.assign(output, { columns: 60, rows: 8 });
  let text = ''; output.on('data', c => { text += String(c); });
  return { input, output, text: () => text };
}
it('bounds the picker to terminal rows and columns and keeps selection visible', async () => {
  const s = streams(); const selection = pickTask(tasks, s.input, s.output);
  const first = s.text().replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '').trim().split('\n');
  expect(first.length).toBeLessThanOrEqual(7);
  expect(first.every(line => Array.from(line).length <= 60)).toBe(true);
  s.input.emit('data', Buffer.from('\x1b[A\r'));
  expect(await selection).toBe(tasks[29]!.taskId);
});
it.each(['end', 'close', 'error'] as const)('restores raw mode, idle input, cursor and owned listeners after %s', async event => {
  const s = streams();
  const beforeInput = s.input.eventNames().map(name => [name, s.input.listenerCount(name)]);
  const beforeOutput = s.output.listenerCount('error'); const beforeSignal = process.listenerCount('SIGINT');
  const selection = pickTask(tasks.slice(0, 2), s.input, s.output);
  const outcome = selection.catch(error => error);
  s.input.emit(event, ...(event === 'error' ? [new Error('terminal gone')] : []));
  if (event === 'error') expect(await outcome).toMatchObject({ message: 'terminal gone' }); else expect(await outcome).toBeNull();
  expect(s.input.isRaw).toBe(false); expect(s.input.isPaused()).toBe(true);
  expect(s.input.eventNames().map(name => [name, s.input.listenerCount(name)])).toEqual(beforeInput);
  expect(s.output.listenerCount('error')).toBe(beforeOutput); expect(process.listenerCount('SIGINT')).toBe(beforeSignal);
  expect(s.text()).toContain('\x1b[?25h');
});

// This oracle covers these exact fixtures: ASCII plus flag/keycap graphemes.
// Count terminal cells rather than Unicode code points or the production width helper.
function emojiFixtureCells(line: string): number {
  const emoji = line.match(/🇨🇳|1️⃣/g) ?? [];
  return line.replace(/🇨🇳|1️⃣/g, '').length + emoji.length * 2;
}
it.each(['🇨🇳', '1️⃣'])('keeps repeated %s on one physical row during selection and cancellation', async emoji => {
  const choices = [
    { ...tasks[0]!, taskId: '00000000-0000-4000-8000-000000000000', name: emoji.repeat(50) },
    { ...tasks[1]!, taskId: '10000000-0000-4000-8000-000000000001', name: emoji.repeat(50) },
  ];
  for (const keys of ['\x1b[B\r', '\x03']) {
    const s = streams(); const selection = pickTask(choices, s.input, s.output);
    const initialLines = s.text().replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '').trimEnd().split('\n');
    s.input.emit('data', Buffer.from(keys));
    expect(await selection).toBe(keys === '\x03' ? null : choices[1]!.taskId);
    expect(initialLines.every(line => emojiFixtureCells(line) <= 59)).toBe(true);
    expect(s.input.isRaw).toBe(false); expect(s.input.isPaused()).toBe(true);
    expect(s.text()).toContain('\x1b[?25h');
  }
});
it('refuses a narrow terminal before offering indistinguishable long UUID prefixes', async () => {
  const s = streams(); Object.assign(s.output, { columns: 30 });
  const beforeListeners = s.input.eventNames();
  const outcome = pickTask(tasks.slice(0, 2), s.input, s.output).catch(error => error);
  // If the old implementation starts a chooser, cancel so a failing test cannot leak listeners.
  if (s.input.isRaw) s.input.emit('data', Buffer.from('\x03'));
  expect(await outcome).toMatchObject({ code: 'TERMINAL_TOO_NARROW', message: expect.stringMatching(/Resize.*open --task <task-uuid>/) });
  expect(s.text()).toBe(''); expect(s.input.isRaw).toBe(false);
  expect(s.input.eventNames()).toEqual(beforeListeners);
});
it.each([
  ['arrow redraw', '\x1b[B'],
  ['Enter without an arrow', '\r'],
])('rejects a terminal shrink before %s and restores the terminal without selecting a task', async (_action, key) => {
  const s = streams();
  const beforeInput = s.input.eventNames().map(name => [name, s.input.listenerCount(name)]);
  const beforeOutput = s.output.listenerCount('error'); const beforeSignal = process.listenerCount('SIGINT');
  let acceptedTask: string | null = null;
  const outcome = pickTask(tasks.slice(0, 2), s.input, s.output).then(taskId => { acceptedTask = taskId; return taskId; }, error => error);
  const initialOutput = s.text();
  expect(s.input.isRaw).toBe(true);
  Object.assign(s.output, { columns: 30 });
  try {
    // Errors from data callbacks must reject the picker, never escape EventEmitter.
    expect(() => s.input.emit('data', Buffer.from(key))).not.toThrow();
  } finally {
    // Keep RED safe if the old picker redraws and waits for another key.
    if (s.input.isRaw) s.input.emit('data', Buffer.from('\x03'));
  }
  expect(await outcome).toMatchObject({ code: 'TERMINAL_TOO_NARROW', message: expect.stringMatching(/Resize.*open --task <task-uuid>/) });
  expect(acceptedTask).toBeNull();
  expect(s.input.isRaw).toBe(false); expect(s.input.isPaused()).toBe(true);
  expect(s.input.eventNames().map(name => [name, s.input.listenerCount(name)])).toEqual(beforeInput);
  expect(s.output.listenerCount('error')).toBe(beforeOutput); expect(process.listenerCount('SIGINT')).toBe(beforeSignal);
  expect(s.text()).toBe(initialOutput + '\x1b[?25h');
});
