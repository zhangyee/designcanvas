import { stripVTControlCharacters } from 'node:util';
import type { TaskReadView } from '@designcanvas/core';
import type { OpenResult } from './commands/server.js';
import { toEnvelope } from './envelope.js';

/** Stored names are data, never terminal instructions or extra rows. */
export function terminalText(value: string): string {
  return stripVTControlCharacters(value).replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, ' ').replace(/\s+/gu, ' ').trim();
}
const segments = new Intl.Segmenter(undefined, { granularity: 'grapheme' });
function columns(value: string): number {
  let width = 0;
  for (const { segment } of segments.segment(value)) {
    const cp = segment.codePointAt(0)!;
    width += /^\p{Mark}+$/u.test(segment) ? 0 : /[\p{Extended_Pictographic}\p{Regional_Indicator}\u20e3]/u.test(segment) || cp >= 0x1100 && (cp <= 0x115f || cp >= 0x2329 && cp <= 0x232a || cp >= 0x2e80 && cp <= 0xa4cf || cp >= 0xac00 && cp <= 0xd7a3 || cp >= 0xf900 && cp <= 0xfaff || cp >= 0xfe10 && cp <= 0xfe6f || cp >= 0xff00 && cp <= 0xff60 || cp >= 0xffe0 && cp <= 0xffe6 || cp >= 0x20000) ? 2 : 1;
  }
  return width;
}
export function clipped(value: string, limit: number): string {
  if (columns(value) <= limit) return value;
  let result = '';
  for (const { segment } of segments.segment(value)) {
    if (columns(result + segment) > limit - 1) break;
    result += segment;
  }
  return result + '…';
}
export function taskLabels(tasks: TaskReadView[]): string[] {
  let length = 8;
  while (length < 36 && new Set(tasks.map(task => task.taskId.slice(0, length))).size !== tasks.length) length++;
  return tasks.map(task => task.taskId.slice(0, length));
}
export const emptyTasks = 'No tasks yet. Use /design in your agent conversation to prepare a design task.\n';
export function taskTable(tasks: TaskReadView[], terminalColumns = 100): string {
  if (!tasks.length) return emptyTasks;
  const labels = taskLabels(tasks);
  const rows = tasks.map((task, index) => [
    labels[index]!,
    String(task.variants.length),
    String(task.variants.reduce((sum, variant) => sum + variant.artboards.length, 0)),
    terminalText(task.designVersion?.label ?? (task.readOnly ? '—' : 'Unversioned')),
    terminalText(task.name),
  ]);
  const headers = ['ID', 'VARIANTS', 'ARTBOARDS', 'VERSION', 'NAME'];
  const widths = headers.slice(0, 4).map((header, index) => Math.max(header.length, ...rows.map(row => columns(row[index]!))));
  const nameWidth = Math.max(8, Math.min(60, terminalColumns - widths.reduce((a, b) => a + b, 0) - 8));
  return [headers, ...rows].map(row => row.map((cell, index) => index < 4 ? cell + ' '.repeat(widths[index]! - columns(cell)) : clipped(cell, nameWidth)).join('  ')).join('\n') + '\n';
}
export function humanOpen(opened: OpenResult): string {
  const task = `«${terminalText(opened.taskName)}»`;
  if ('browser' in opened && !opened.opened) return `Studio is ready for the browser to connect to ${task}.\n`;
  const host = 'browser' in opened ? { codex: 'Codex', claude: 'Claude' }[opened.browser] : 'Orca';
  const version = opened.designVersion ? ` · ${terminalText(opened.designVersion.label)}` : '';
  return `Opened ${task}${version} in ${host}.\n`;
}
export function humanFailure(error: unknown): string {
  const { error: failure } = toEnvelope(error);
  const message = failure.code === 'PROJECT_NOT_INITIALIZED' ? 'This project has no DesignCanvas data. Use /design in your agent conversation to prepare it.' : failure.message;
  return `${terminalText(failure.code)}: ${terminalText(message).replace(/https?:\/\/\S+/giu, '[redacted URL]')}\n`;
}
