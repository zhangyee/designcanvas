import { expect, it, vi } from 'vitest';
import { applyTransaction } from '@designcanvas/core';
import { service } from './fixture.js';
import { randomUUID } from 'node:crypto';
import { Hono } from 'hono';
import { SSEStreamingApi } from 'hono/streaming';
import { publishCommit } from '../../core/src/commit-events.js';
import { setup } from '../../core/test/transaction-fixture.js';
import { Events, RevisionSubscription } from '../src/events.js';
import { eventStream } from '../src/routes/events.js';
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
it('bounds a revision subscription and detaches synchronously on overflow', async () => {
  const s = await setup(); const events = new Events(s.project); let aborts = 0;
  const subscription = new RevisionSubscription(events, s.taskId, () => {}, () => { aborts++; });
  // Inspect real retained listeners; no extra production diagnostics API is needed.
  const listeners = (events as unknown as { listeners: Set<unknown> }).listeners;
  try {
    for (let revision = 2; revision < 1002; revision++) {
      publishCommit(s.project, { taskId: s.taskId, revision, changedArtboards: [s.artboard.id] });
      expect(subscription.pending.length).toBeLessThanOrEqual(256);
      expect(listeners.size).toBeLessThanOrEqual(1);
      if (revision === 258) { expect(listeners.size).toBe(0); expect(subscription.pending).toHaveLength(0); expect(aborts).toBe(1); }
    }
    expect(aborts).toBe(1); expect(subscription.pending).toHaveLength(0);
  } finally { subscription.close(); events.dispose(); }
});
it.each(['overflow', 'session expiry'] as const)('aborts a non-reading SSE consumer on %s even with a blocked write', async reason => {
  const s = await setup(); const events = new Events(s.project);
  const app = new Hono(); const expires = Date.now() + (reason === 'session expiry' ? 500 : 30_000);
  app.get('/events', c => eventStream(c, s.project, { taskId: s.taskId, csrf: 'unused', expires }, events, () => {}));
  const write = SSEStreamingApi.prototype.writeSSE; let writingRevision = false; let revisionWrites = 0;
  const writes = vi.spyOn(SSEStreamingApi.prototype, 'writeSSE').mockImplementation(async function (this: SSEStreamingApi, message) {
    if (message.event === 'revision') { writingRevision = true; revisionWrites++; }
    try { return await write.call(this, message); } finally { if (message.event === 'revision') writingRevision = false; }
  });
  const aborts = vi.spyOn(SSEStreamingApi.prototype, 'abort');
  const listeners = (events as unknown as { listeners: Set<unknown> }).listeners;
  const response = await app.request('/events?afterRevision=0');
  try {
    // Leave the actual response unread: its first manifest fills the stream buffer.
    await vi.waitFor(() => expect(writes.mock.calls.some(([message]) => message.event === 'manifest')).toBe(true));
    publishCommit(s.project, { taskId: s.taskId, revision: 2, changedArtboards: [s.artboard.id] });
    await vi.waitFor(() => expect(writingRevision).toBe(true));
    if (reason === 'overflow') {
      for (let revision = 3; revision < 1003; revision++) publishCommit(s.project, { taskId: s.taskId, revision, changedArtboards: [s.artboard.id] });
      // Must detach inside the synchronous overflow callback, before a blocked writer resumes.
      expect(listeners.size).toBe(0); expect(aborts).toHaveBeenCalledTimes(1);
    } else await vi.waitFor(() => { expect(listeners.size).toBe(0); expect(aborts).toHaveBeenCalledTimes(1); });
    await vi.waitFor(() => expect(writingRevision).toBe(false));
    expect(revisionWrites).toBe(1);
    const result = await Promise.race([response.text(), new Promise<string>(resolve => setTimeout(() => resolve('DID NOT CLOSE'), 200))]);
    expect(result).not.toBe('DID NOT CLOSE'); expect(result).toContain('event: manifest');
  } finally { await response.body?.cancel().catch(() => {}); events.dispose(); writes.mockRestore(); aborts.mockRestore(); }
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
