import { useState } from 'react';
import type { StudioState, StudioStore } from '../state/studio-store.js';
export function SnapshotsPanel({ store, state }: { store: StudioStore; state: StudioState }) {
  const [name, setName] = useState('');
  return <section aria-label="Snapshots"><h2>Snapshots</h2><label>Snapshot name<input value={name} onChange={event => setName(event.target.value)} /></label><button disabled={state.pending || !!state.manifest?.readOnly || !name.trim()} onClick={() => { void store.execute([{ type: 'snapshot.create', snapshotId: crypto.randomUUID(), name: name.trim() }], false).then(saved => { if (saved) setName(''); }); }}>Save snapshot</button>
    {[...(state.manifest?.snapshots ?? [])].reverse().map(snapshot => <div key={snapshot.id}><span>{snapshot.name ?? 'Automatic'} · revision {snapshot.taskRevision} · {snapshot.createdAt}</span><button disabled={state.pending || !!state.manifest?.readOnly} onClick={() => { void store.execute([{ type: 'snapshot.restore', snapshotId: snapshot.id }], false); }}>Restore {snapshot.name ?? `revision ${snapshot.taskRevision}`}</button><button disabled={state.pending || !!state.manifest?.readOnly} onClick={() => { void store.execute([{ type: 'snapshot.pin', snapshotId: snapshot.id, pinned: !snapshot.pinned }], false); }}>{snapshot.pinned ? 'Unpin' : 'Pin'} {snapshot.name ?? `revision ${snapshot.taskRevision}`}</button></div>)}
  </section>;
}
