import { randomUUID } from 'node:crypto';
import { DesignCanvasError, UuidSchema } from '@designcanvas/core';
import { z } from 'zod';
import { cookieValue, equalSecret, secret } from '../auth.js';

export const ConnectInput = z.object({ connectionId: UuidSchema }).strict();
export const ClaimInput = ConnectInput.extend({ taskId: UuidSchema }).strict();

interface Connection {
  proof?: string;
  expires: number;
  taskId?: string;
  opened?: boolean;
}

/** A public connection ID only correlates the two sides of the handoff. The
 * intended page holds a separate short-lived HttpOnly cookie to redeem it. */
export class BrowserConnections {
  private readonly pending = new Map<string, Connection>();
  constructor(private readonly ttlMs = 60_000) {}

  private register(entry: Omit<Connection, 'expires'>) {
    const now = Date.now();
    for (const [id, entry] of this.pending) if (entry.expires <= now) this.pending.delete(id);
    if (this.pending.size >= 128) throw new DesignCanvasError('BROWSER_CONNECT_BUSY', 'Too many pending Studio browser connections. Retry shortly.', { retryable: true });
    const id = randomUUID();
    this.pending.set(id, { ...entry, expires: now + this.ttlMs });
    return id;
  }

  // The single-use /open token already authenticates a system browser.
  // This ID only tracks its /session acknowledgement and cannot redeem a cookie.
  trackLaunch(taskId: string) {
    return this.register({ taskId });
  }

  create() {
    const proof = secret();
    const id = this.register({ proof });
    return { id, cookie: `${this.cookieName(id)}=${proof}; Path=/connect/redeem; Max-Age=${Math.ceil(this.ttlMs / 1000)}; HttpOnly; SameSite=Strict` };
  }

  private get(id: string) {
    const entry = this.pending.get(id);
    if (entry && entry.expires > Date.now()) return entry;
    this.pending.delete(id);
  }

  private cookieName(id: string) { return `dc-connect-${id}`; }

  expiredCookie(id: string) {
    return `${this.cookieName(id)}=; Path=/connect/redeem; Max-Age=0; HttpOnly; SameSite=Strict`;
  }

  claim(id: string, taskId: string) {
    const entry = this.get(id);
    if (!entry) return { status: 'expired' } as const;
    if (entry.taskId && entry.taskId !== taskId) return { status: 'conflict' } as const;
    entry.taskId = taskId;
    return { status: 'accepted', opened: entry.opened === true } as const;
  }

  redeem(id: string, cookie: string | undefined) {
    const entry = this.get(id);
    if (!entry?.proof || !equalSecret(cookieValue(cookie, this.cookieName(id)), entry.proof)) return { status: 'denied' } as const;
    if (!entry.taskId) return { status: 'pending' } as const;
    delete entry.proof;
    return { status: 'authorized', taskId: entry.taskId } as const;
  }

  opened(id: string) {
    const entry = this.get(id);
    if (entry && !entry.proof) entry.opened = true;
  }
}

export function connectionPage(id: string, projectHash: string): string {
  return `<!doctype html><html lang="en"><meta charset="utf-8"><title>Open DesignCanvas Studio</title><main data-project="${projectHash}"><h1>Open DesignCanvas Studio</h1><p id="status" role="status">Waiting for your agent to connect this tab.</p><p>Connection ID <code id="connection-id">${id}</code></p></main><script type="module" src="/connect/client.js"></script></html>`;
}

export const connectionClient = `
const connectionId = document.getElementById('connection-id').textContent;
const status = document.getElementById('status');
const deadline = Date.now() + 60000;
async function connect() {
  try {
    const response = await fetch('/connect/redeem', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ connectionId }), redirect: 'error', cache: 'no-store',
    });
    if (response.status === 202 && Date.now() < deadline) {
      setTimeout(connect, 300);
      return;
    }
    if (response.status === 200) {
      const { taskId } = await response.json();
      location.replace('/studio?taskId=' + encodeURIComponent(taskId));
      return;
    }
  } catch {}
  status.textContent = 'Connection expired or failed. Reopen the task from your agent.';
}
connect();
`;
