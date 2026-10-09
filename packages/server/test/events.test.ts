import { expect, it } from 'vitest';
import { applyTransaction } from '@designcanvas/core';
import { service } from './fixture.js';
import { randomUUID } from 'node:crypto';
it('sends a gap manifest before ordered committed events, excluding failed transactions', async () => {
  const s = await service(); const b = await s.browser();
  const abort = new AbortController();
  const response = await fetch(`${s.origin}/events?taskId=${s.taskId}`, { headers: { cookie: b.cookie, 'last-event-id': '0' }, signal: abort.signal });
  expect(response.headers.get('content-type')).toContain('text/event-stream');
  const reader = response.body!.getReader(); let buffer = '';
  const next = async () => { while (!buffer.includes('\n\n')) { const chunk = await reader.read(); buffer += new TextDecoder().decode(chunk.value); } const index = buffer.indexOf('\n\n'); const event = buffer.slice(0, index); buffer = buffer.slice(index + 2); return event; };
  try {
    const gap = await next(); expect(gap).toContain('event: manifest'); expect(gap).toContain('"taskRevision":1');
    const firstCommitted = next();
    await expect(applyTransaction(s.project, s.patch(1, 'color', 'red'), { failAt: 'before-manifest-rename' })).rejects.toThrow();
    expect(await Promise.race([firstCommitted.then(() => 'emitted'), new Promise<string>(resolve => setTimeout(() => resolve('quiet'), 80))])).toBe('quiet');
    await s.cli('/internal/command', { command: 'transaction apply', input: s.patch(1, 'color', 'blue') });
    await s.cli('/internal/command', { command: 'transaction apply', input: s.patch(2, 'color', 'green') });
    expect(await firstCommitted).toContain(`data: ${JSON.stringify({ taskId: s.taskId, revision: 2, changedArtboards: [s.artboard.id] })}`);
    expect(await next()).toContain('"revision":3');
  } finally { abort.abort(); await reader.cancel().catch(() => {}); }
});
it('broadcasts each durable partial success even when the enclosing command fails', async () => {
  const s = await service(); const b = await s.browser(); const abort = new AbortController();
  const response = await fetch(`${s.origin}/events?taskId=${s.taskId}&afterRevision=0`, { headers: { cookie: b.cookie }, signal: abort.signal });
  const reader = response.body!.getReader(); await reader.read();
  const id = randomUUID();
  try {
    const result = await s.cli('/internal/command', { command: 'artboard create', input: { schemaVersion: 1, taskId: s.taskId, variantId: s.variantId, baseTaskRevision: 1, artboards: [{ id, name: 'Good', semanticSlot: 'good', width: 10, height: 10, html: '<p>Good</p>' }, { bad: true }] } });
    expect((await result.json() as any).error.code).toBe('PARTIAL_FAILURE');
    expect(new TextDecoder().decode((await reader.read()).value)).toContain(`"changedArtboards":["${id}"]`);
  } finally { abort.abort(); await reader.cancel().catch(() => {}); }
});
