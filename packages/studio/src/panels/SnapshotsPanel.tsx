import { useState } from 'react';
import type { SnapshotV1 } from '@designcanvas/core';
import type { StudioState, StudioStore } from '../state/studio-store.js';

type SnapshotPanelProps = { store: StudioStore; state: StudioState };

function SnapshotActions({ store, state, snapshot, label }: SnapshotPanelProps & { snapshot: SnapshotV1; label: string }) {
  const disabled = state.pending || state.textDraftDirty || !!state.manifest?.readOnly;
  const pinAction = snapshot.pinned ? 'Unpin' : 'Pin';
  return <div className="snapshot-actions">
    <button type="button" disabled={disabled} aria-label={`Restore ${label}`}
      onClick={() => { void store.execute([{ type: 'snapshot.restore', snapshotId: snapshot.id }], false); }}>Restore</button>
    <button type="button" disabled={disabled} aria-label={`${pinAction} ${label}`}
      onClick={() => { void store.execute([{ type: 'snapshot.pin', snapshotId: snapshot.id, pinned: !snapshot.pinned }], false); }}>{pinAction}</button>
  </div>;
}

export function VersionHistory({ store, state }: SnapshotPanelProps) {
  const versions = state.manifest?.designVersions;
  const active = state.manifest?.designVersion;
  if (!versions) return null;
  const snapshots = new Map(state.manifest?.snapshots.map(snapshot => [snapshot.id, snapshot]));

  return <section aria-label="Version history">
    <h2>Version history</h2>
    {versions.length === 0 ? <p>No design versions saved.</p> : <ul className="snapshot-list" role="list">
      {versions.map(version => {
        const snapshot = snapshots.get(version.snapshotId);
        const isBase = active?.snapshotId === version.snapshotId;
        const isCurrent = isBase && active?.status === 'version';
        return <li key={version.snapshotId} className="snapshot-row" aria-current={isCurrent || undefined}>
          <div className="snapshot-title">
            <strong>{version.version}</strong>
            {isBase && <span>{isCurrent ? 'Current canvas' : 'Draft base'}</span>}
          </div>
          <div className="snapshot-description">{version.title}</div>
          <small className="snapshot-metadata">
            <span className="snapshot-scope">{version.scope}</span>
            {version.artboards !== undefined && ` · ${version.artboards} ${version.artboards === 1 ? 'artboard' : 'artboards'}`}
          </small>
          {snapshot && <SnapshotActions store={store} state={state} snapshot={snapshot} label={version.version} />}
        </li>;
      })}
    </ul>}
  </section>;
}

export function SnapshotsPanel({ store, state }: SnapshotPanelProps) {
  const [name, setName] = useState('');
  const versionIds = new Set(state.manifest?.designVersions?.map(version => version.snapshotId));
  const backups = state.manifest?.snapshots.filter(snapshot => !versionIds.has(snapshot.id)) ?? [];
  const disabled = state.pending || state.textDraftDirty || !!state.manifest?.readOnly || !name.trim();
  return <section aria-label="Snapshots">
    <h2>Snapshots</h2>
    <label>Snapshot name<input value={name} onChange={event => setName(event.target.value)} /></label>
    <button type="button" disabled={disabled} onClick={() => {
      void store.execute([{ type: 'snapshot.create', snapshotId: crypto.randomUUID(), name: name.trim() }], false).then(saved => {
        if (saved) setName('');
      });
    }}>Save snapshot</button>
    {backups.length > 0 && <ul className="snapshot-list" role="list">
      {backups.reverse().map(snapshot => <li key={snapshot.id} className="snapshot-row">
        <span className="snapshot-description" title={`Revision ${snapshot.taskRevision}`}>{snapshot.name ?? 'Automatic'}</span>
        <time className="snapshot-metadata" dateTime={snapshot.createdAt}>{snapshot.createdAt}</time>
        <SnapshotActions store={store} state={state} snapshot={snapshot} label={snapshot.name ?? `revision ${snapshot.taskRevision}`} />
      </li>)}
    </ul>}
  </section>;
}
