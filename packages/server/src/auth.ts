import { randomBytes, timingSafeEqual } from 'node:crypto';
export const secret = () => randomBytes(32).toString('base64url');
export function equalSecret(left: string | undefined, right: string): boolean {
  return typeof left === 'string' && Buffer.byteLength(left) === Buffer.byteLength(right) && timingSafeEqual(Buffer.from(left), Buffer.from(right));
}
export interface Session { taskId: string; csrf: string; expires: number }
export class Auth {
  private readonly tokens = new Map<string, { taskId: string; expires: number }>();
  private readonly sessions = new Map<string, Session>();
  constructor(private readonly tokenMs = 60_000, private readonly sessionMs = 8 * 60 * 60_000, readonly cookieName = 'dc-session') {}
  issue(taskId: string): string {
    this.sweep(); const token = secret(); this.tokens.set(token, { taskId, expires: Date.now() + this.tokenMs }); return token;
  }
  redeem(token: string): { id: string; session: Session } | undefined {
    const value = this.tokens.get(token); this.tokens.delete(token);
    if (!value || value.expires <= Date.now()) return;
    this.sweep(); const id = secret(); const session = { taskId: value.taskId, csrf: secret(), expires: Date.now() + this.sessionMs };
    this.sessions.set(id, session); return { id, session };
  }
  session(cookie: string | undefined): Session | undefined {
    const prefix = `${this.cookieName}=`;
    const id = cookie?.split(';').map(part => part.trim()).find(part => part.startsWith(prefix))?.slice(prefix.length);
    if (!id) return; const session = this.sessions.get(id);
    if (!session || session.expires <= Date.now()) { this.sessions.delete(id); return; } return session;
  }
  private sweep(): void {
    for (const map of [this.tokens, this.sessions]) for (const [key, value] of map) if (value.expires <= Date.now()) map.delete(key);
    // Local credentials remain bounded even if a client repeatedly requests opens.
    for (const map of [this.tokens, this.sessions]) while (map.size >= 1024) map.delete(map.keys().next().value!);
  }
}
