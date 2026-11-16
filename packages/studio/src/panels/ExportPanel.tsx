import { useEffect, useRef, useState } from 'react';
import type { StudioState, StudioStore } from '../state/studio-store.js';

interface ExportResult { artboardId: string; ok: boolean; destination: string; error?: { code: string; message: string } }
interface ExportReport { taskRevision?: number; results: ExportResult[]; manifest?: string; affectedDestinations?: string[]; rolledBack?: boolean; manifestError?: { code: string; message: string } }
export function ExportPanel({ store, state, currentArtboardRequest = 0 }: { store: StudioStore; state: StudioState; currentArtboardRequest?: number }) {
  const [format, setFormat] = useState<'png' | 'pdf'>('png'); const [scale, setScale] = useState('1');
  const [scope, setScope] = useState('current'); const [selected, setSelected] = useState<string[]>([]); const [destination, setDestination] = useState('');
  useEffect(() => { if (currentArtboardRequest) setScope('current'); }, [currentArtboardRequest]);
  const busy = useRef(false);
  const [choosing, setChoosing] = useState(false); const [checking, setChecking] = useState(false); const [reachable, setReachable] = useState(false); const [connectionIssue, setConnectionIssue] = useState(''); const [recovery, setRecovery] = useState('');
  const [pending, setPending] = useState<string[]>(); const [report, setReport] = useState<ExportReport>(); const [error, setError] = useState(''); const [unsupported, setUnsupported] = useState(false);
  const boards = state.manifest?.variants.flatMap(variant => variant.artboards) ?? [];
  const ids = scope === 'all' ? boards.map(board => board.id) : scope === 'selected' ? boards.filter(board => selected.includes(board.id)).map(board => board.id) : state.active ? [state.active.id] : [];
  const blocked = state.manifest?.readOnly ? 'Upgrade DesignCanvas before exporting this newer task.' : !state.briefConfirmed ? 'Confirm the brief before exporting artboards.' : !state.active ? 'Open an artboard to export.' : connectionIssue ? connectionIssue : state.status === 'offline' ? 'Cannot reach the local DesignCanvas service. Check the connection before exporting.' : state.status === 'conflict' ? 'Review the conflicting edit before exporting.' : state.textDraftDirty ? 'Finish or cancel the local draft before exporting.' : state.pending || state.status === 'saving' ? 'Wait for the current edit to save before exporting.' : '';
  const connectionFailure = (detail: { code?: string }) => {
    if (detail.code === 'NETWORK_ERROR') setConnectionIssue('Cannot reach the local DesignCanvas service. Check the connection before exporting.');
    else if (['SESSION_EXPIRED', 'FORBIDDEN', 'SESSION_CHANGED'].includes(detail.code ?? '')) setConnectionIssue('The browser session is unavailable or access was denied. Reopen this design task through your agent.');
  };
  const choose = async () => {
    if (busy.current || blocked || unsupported) return;
    busy.current = true; setChoosing(true); setError('');
    try { const result = await store.client.chooseExportDirectory(); if (result.directory !== null) setDestination(result.directory); }
    catch (failure) { const detail = failure as { code?: string; message?: string }; connectionFailure(detail); setError(`${detail.code ?? 'DIRECTORY_CHOOSER_FAILED'}: ${detail.message ?? 'Folder selection failed'}`); if (detail.code === 'UNSUPPORTED_PLATFORM') setUnsupported(true); }
    finally { busy.current = false; setChoosing(false); }
  };
  const checkConnection = async () => {
    if (checking) return;
    setChecking(true); setRecovery(''); setReachable(false);
    try {
      await store.client.probeConnection(); setReachable(true); setConnectionIssue('');
      const current = store.snapshot();
      setRecovery(current.textDraftDirty || current.pending || current.status === 'conflict' || current.status === 'saving' ? 'The service is reachable. Finish or review the local draft, saving edit or conflict before reconnecting.' : `The service is reachable. This check preserves the current editor state. If this page remains disconnected, ask your agent to reopen “${state.manifest?.name ?? 'this design'}”.`);
    } catch (failure) {
      const detail = failure as { code?: string }; connectionFailure(detail);
      setRecovery(detail.code === 'NETWORK_ERROR' ? `The local service is still unavailable. Ask your agent to reopen “${state.manifest?.name ?? 'this design'}”. Keep this page open to preserve local drafts. Inspect the selected folder before retrying an export.` : 'The browser session is unavailable or changed. Ask your agent to reopen this design task; keep this page open to preserve local drafts.');
    } finally { setChecking(false); }
  };
  const run = async () => {
    if (blocked || busy.current || !ids.length || !destination.startsWith('/')) return;
    const captured = [...ids]; busy.current = true; setPending(captured); setError('');
    try {
      setReport(await store.client.command<ExportReport>(`export ${format}`, { outputDirectory: destination, ...(format === 'png' ? { scale: Number(scale) } : {}), artboardIds: captured }));
    } catch (failure) {
      const detail = failure as { code?: string; message?: string; details?: ExportReport }; connectionFailure(detail);
      if (detail.details && Array.isArray(detail.details.results)) setReport(detail.details);
      setError(detail.code === 'NETWORK_ERROR' ? 'Connection lost. The export outcome is unknown. Inspect the selected folder before explicitly retrying; files may have been written.' : `${detail.code ?? 'EXPORT_FAILED'}: ${detail.message ?? 'Native export failed'}`);
      if (detail.code === 'UNSUPPORTED_PLATFORM') setUnsupported(true);
    } finally { busy.current = false; setPending(undefined); }
  };
  return <section className="export-panel" aria-label="Export"><h2>Export</h2><fieldset disabled={!!pending || choosing || checking}>
    <label>Export format<select aria-label="Export format" value={format} onChange={event => setFormat(event.target.value as 'png' | 'pdf')}><option value="png">PNG</option><option value="pdf">PDF</option></select></label>
    {format === 'png' ? <label>PNG scale<select aria-label="PNG scale" value={scale} onChange={event => setScale(event.target.value)}>{['1', '2', '3'].map(value => <option key={value} value={value}>{value}×</option>)}</select></label> : <p>PDF uses a 2× raster on each artboard’s logical page size.</p>}
    <label>Export scope<select aria-label="Export scope" value={scope} onChange={event => setScope(event.target.value)}><option value="current">Current artboard</option><option value="selected">Selected artboards</option><option value="all">All artboards</option></select></label>
    {scope === 'selected' && boards.map(board => <label key={board.id}><input type="checkbox" aria-label={`Export ${board.name}`} checked={selected.includes(board.id)} onChange={event => setSelected(previous => event.target.checked ? [...previous, board.id] : previous.filter(id => id !== board.id))} />{board.name}</label>)}
    <div className="export-destination"><span>Export folder</span><button type="button" className="export-choose" disabled={!!blocked || unsupported || choosing || !!pending} onClick={() => { void choose(); }}>{choosing ? 'Choosing folder…' : 'Choose folder'}</button><p aria-label="Export destination">{destination || 'No folder selected'}</p></div>
    <button type="button" className="export-primary" disabled={!!blocked || unsupported || choosing || checking || !!pending || !ids.length || !destination.startsWith('/')} onClick={() => { void run(); }}>{pending ? `Exporting ${format.toUpperCase()}…` : `Export ${format.toUpperCase()}`}</button>
    {!blocked && !destination && <p>Choose a folder, then export.</p>}{!blocked && !ids.length && <p>Select at least one artboard to export.</p>}
  </fieldset>
    {blocked && <p>{blocked}</p>}
    {(connectionIssue || state.status === 'offline' || reachable) && <div className="export-recovery"><button type="button" disabled={checking || choosing || !!pending} onClick={() => { void checkConnection(); }}>{checking ? 'Checking connection…' : 'Check connection'}</button>{recovery && <p role="status">{recovery}</p>}</div>}
    {error && <p role="alert">{error}</p>}
    {(pending || report) && <div role="status" aria-label="Export progress">{pending ? `Native export in progress: waiting for ${pending.length} artboards.` : `${report!.results.filter(item => item.ok).length} of ${report!.results.length} artboards exported${report!.taskRevision === undefined ? '' : ` at revision ${report!.taskRevision}`}.`}</div>}
    {pending && <ul>{pending.map(id => <li key={id}>{boards.find(board => board.id === id)?.name ?? id}: Waiting for native result</li>)}</ul>}
    {report && <><ul>{report.results.map(item => <li key={item.artboardId}>{boards.find(board => board.id === item.artboardId)?.name ?? item.artboardId}: {item.ok ? 'Exported' : `${item.error?.code ?? 'EXPORT_FAILED'}: ${item.error?.message ?? 'Failed'}`}{item.destination && <div>Destination: {item.destination}</div>}</li>)}</ul>{report.manifest && <p>Manifest: {report.manifest}</p>}{report.manifestError && <p role="alert">{report.manifestError.code}: {report.manifestError.message}</p>}{!!report.affectedDestinations?.length && <p role="alert">Cleanup incomplete. Inspect: {report.affectedDestinations.join(', ')}</p>}</>}
  </section>;
}
