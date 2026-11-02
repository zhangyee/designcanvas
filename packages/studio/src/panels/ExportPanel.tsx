import { useEffect, useState } from 'react';
import type { StudioState, StudioStore } from '../state/studio-store.js';

interface ExportResult { artboardId: string; ok: boolean; destination: string; error?: { code: string; message: string } }
interface ExportReport { taskRevision?: number; results: ExportResult[]; manifest?: string; affectedDestinations?: string[]; rolledBack?: boolean; manifestError?: { code: string; message: string } }
export function ExportPanel({ store, state, currentArtboardRequest = 0 }: { store: StudioStore; state: StudioState; currentArtboardRequest?: number }) {
  const [format, setFormat] = useState<'png' | 'pdf'>('png'); const [scale, setScale] = useState('1');
  const [scope, setScope] = useState('current'); const [selected, setSelected] = useState<string[]>([]); const [destination, setDestination] = useState('');
  useEffect(() => { if (currentArtboardRequest) setScope('current'); }, [currentArtboardRequest]);
  const [pending, setPending] = useState<string[]>(); const [report, setReport] = useState<ExportReport>(); const [error, setError] = useState(''); const [unsupported, setUnsupported] = useState(false);
  const boards = state.manifest?.variants.flatMap(variant => variant.artboards) ?? [];
  const ids = scope === 'all' ? boards.map(board => board.id) : scope === 'selected' ? boards.filter(board => selected.includes(board.id)).map(board => board.id) : state.active ? [state.active.id] : [];
  const blocked = state.manifest?.readOnly ? 'Upgrade DesignCanvas before exporting this newer task.' : !state.briefConfirmed ? 'Confirm the brief before exporting artboards.' : !state.active ? 'Open an artboard to export.' : state.pending || state.status !== 'saved' ? 'Wait for the current edit to save before exporting.' : '';
  const run = async () => {
    if (blocked || pending || !ids.length || !destination.startsWith('/')) return;
    const captured = [...ids]; setPending(captured); setReport(undefined); setError('');
    try {
      setReport(await store.client.command<ExportReport>(`export ${format}`, { outputDirectory: destination, ...(format === 'png' ? { scale: Number(scale) } : {}), artboardIds: captured }));
    } catch (failure) {
      const detail = failure as { code?: string; message?: string; details?: ExportReport };
      if (detail.details && Array.isArray(detail.details.results)) setReport(detail.details);
      setError(`${detail.code ?? 'EXPORT_FAILED'}: ${detail.message ?? 'Native export failed'}`);
      if (detail.code === 'UNSUPPORTED_PLATFORM') setUnsupported(true);
    } finally { setPending(undefined); }
  };
  return <section aria-label="Export"><h2>Export</h2><fieldset disabled={!!pending}>
    <label>Export format<select aria-label="Export format" value={format} onChange={event => setFormat(event.target.value as 'png' | 'pdf')}><option value="png">PNG</option><option value="pdf">PDF</option></select></label>
    {format === 'png' ? <label>PNG scale<select aria-label="PNG scale" value={scale} onChange={event => setScale(event.target.value)}>{['1', '2', '3'].map(value => <option key={value} value={value}>{value}×</option>)}</select></label> : <p>PDF uses a 2× raster on each artboard’s logical page size.</p>}
    <label>Export scope<select aria-label="Export scope" value={scope} onChange={event => setScope(event.target.value)}><option value="current">Current artboard</option><option value="selected">Selected artboards</option><option value="all">All artboards</option></select></label>
    {scope === 'selected' && boards.map(board => <label key={board.id}><input type="checkbox" aria-label={`Export ${board.name}`} checked={selected.includes(board.id)} onChange={event => setSelected(previous => event.target.checked ? [...previous, board.id] : previous.filter(id => id !== board.id))} />{board.name}</label>)}
    <label>Export destination<input aria-label="Export destination" value={destination} placeholder="Absolute local directory" onChange={event => setDestination(event.target.value)} /></label>
    <button disabled={!!blocked || unsupported || !ids.length || !destination.startsWith('/')} onClick={() => { void run(); }}>Export artboards</button>
  </fieldset>
    {blocked && <p>{blocked}</p>}{error && <p role="alert">{error}</p>}
    {(pending || report) && <div role="status" aria-label="Export progress">{pending ? `Native export in progress: waiting for ${pending.length} artboards.` : `${report!.results.filter(item => item.ok).length} of ${report!.results.length} artboards exported${report!.taskRevision === undefined ? '' : ` at revision ${report!.taskRevision}`}.`}</div>}
    {pending && <ul>{pending.map(id => <li key={id}>{boards.find(board => board.id === id)?.name ?? id}: Waiting for native result</li>)}</ul>}
    {report && <><ul>{report.results.map(item => <li key={item.artboardId}>{boards.find(board => board.id === item.artboardId)?.name ?? item.artboardId}: {item.ok ? 'Exported' : `${item.error?.code ?? 'EXPORT_FAILED'}: ${item.error?.message ?? 'Failed'}`}{item.destination && <div>Destination: {item.destination}</div>}</li>)}</ul>{report.manifest && <p>Manifest: {report.manifest}</p>}{report.manifestError && <p role="alert">{report.manifestError.code}: {report.manifestError.message}</p>}{!!report.affectedDestinations?.length && <p role="alert">Cleanup incomplete. Inspect: {report.affectedDestinations.join(', ')}</p>}</>}
  </section>;
}
