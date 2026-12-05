import { expect, it } from 'vitest';
import type { TaskReadView } from '@designcanvas/core';
import { clipped, taskTable } from '../src/human-output.js';

it.each(['🇨🇳', '1️⃣'])('clips %s by terminal cells in both helper output and the task table', emoji => {
  expect(clipped(emoji.repeat(20), 9)).toBe(emoji.repeat(4) + '…');
  const task = { taskId: '00000000-0000-4000-8000-000000000000', name: emoji.repeat(50), taskRevision: 0, variants: [] } as unknown as TaskReadView;
  const row = taskTable([task], 60).trimEnd().split('\n')[1]!;
  const emojiCount = (row.match(new RegExp(emoji, 'gu')) ?? []).length;
  const physicalCells = row.replace(new RegExp(emoji, 'gu'), '').length + emojiCount * 2;
  expect(physicalCells).toBeLessThanOrEqual(60);
});
