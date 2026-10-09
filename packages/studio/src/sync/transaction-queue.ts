import type { TransactionV1 } from '@designcanvas/core';
export interface RevisionEvent { revision: number; changedArtboards: string[] }
export type SaveStatus = 'saving' | 'saved' | 'conflict' | 'offline';
export class TransactionQueue {
  status: SaveStatus = 'saved'; pending = false;
  private base = 0; private events: RevisionEvent[] = []; private sending = false;
  constructor(readonly taskId: string, public revision: number, readonly commit: (tx: TransactionV1) => Promise<RevisionEvent>, readonly apply: (event: RevisionEvent) => void) {}
  begin() { if (this.pending) throw new Error('GESTURE_PENDING'); this.pending = true; this.base = this.revision; }
  receive(event: RevisionEvent) {
    if (event.revision <= this.revision) return;
    if (this.pending) { this.events.push(event); return; }
    this.revision = event.revision; this.apply(event);
  }
  cancel() { if (this.sending) return; this.pending = false; this.flush(); }
  private flush() { const events = this.events.sort((a, b) => a.revision - b.revision); this.events = []; for (const event of events) this.receive(event); }
  async end(operations: TransactionV1['operations']) {
    if (!this.pending || this.sending) throw new Error('NO_GESTURE');
    this.sending = true; this.status = 'saving';
    try {
      if (operations.length) this.events.push(await this.commit({ schemaVersion: 1, taskId: this.taskId, baseTaskRevision: this.base, operations }));
      this.status = 'saved';
    } catch (error) {
      const code = (error as { code?: string }).code;
      this.status = code === 'REVISION_CONFLICT' ? 'conflict' : code === 'NETWORK_ERROR' || error instanceof TypeError ? 'offline' : 'saved'; throw error;
    } finally { this.sending = false; this.pending = false; this.flush(); }
  }
}
