import { useEffect, useRef, useState } from 'react';
import { exportStem, nextExportName } from './export-name.js';
import { Icon } from '../canvas/Icons.js';
import type { StudioState, StudioStore } from '../state/studio-store.js';

interface ExportResult { artboardId: string; ok: boolean; destination: string; error?: { code: string; message: string } }
interface ExportReport { pageCount?: number; taskRevision?: number; results: ExportResult[]; manifest?: string; conflicts?: string[]; affectedDestinations?: string[]; rolledBack?: boolean; cleanupError?: { code: string }; manifestError?: { code: string; message: string } }
export interface CanvasPresentation { theme: 'dark' | 'light' | 'warm'; zoom: number }
interface ExportRequest { format: 'png' | 'pdf'; scale: number; outputDirectory: string; artboardIds: string[]; exportName: string; pdfLayout?: 'pages' | 'canvas'; canvasPresentation?: CanvasPresentation }
interface CapturedReport { data: ExportReport; request: ExportRequest }
interface Collision { request: ExportRequest; key: string; replace: boolean; message: string }
const lostConnection = 'Connection lost. Check the selected folder before retrying.';
const uncertainFiles = 'Some files may remain in the selected folder. Check before retrying.';
function savedCount(data: ExportReport) { return data.rolledBack ? 0 : data.results.filter(item => item.ok).length; }
function outcome({ data, request }: CapturedReport) {
  const count = savedCount(data);
  if (count !== data.results.length || !count) return `${count} of ${data.results.length} artboards exported`;
  const pages = data.pageCount ?? count;
  return request.format === 'pdf' ? `PDF saved · ${pages} ${pages === 1 ? 'page' : 'pages'}${pages === 1 && count > 1 ? ` · ${count} artboards` : ''}` : `${count} ${count === 1 ? 'image' : 'images'} saved`;
}
function previousOutcome(report: CapturedReport) {
  const count = savedCount(report.data);
  const pages = report.data.pageCount ?? count;
  return `Previous export: ${report.request.format.toUpperCase()} · ${report.request.format === 'pdf' ? pages : count} ${report.request.format === 'pdf' ? pages === 1 ? 'page' : 'pages' : count === 1 ? 'image' : 'images'} saved`;
}
function normalizedName(value: string, format: 'png' | 'pdf') { return format === 'pdf' ? value.trim().replace(/\.pdf$/i, '') : value.trim(); }
function validName(value: string) { return !!value && value === value.trim() && new TextEncoder().encode(value).length <= 200 && !/[\\/\u0000-\u001f\u007f-\u009f]/u.test(value) && !/^\.+$/.test(value); }
function failureReason(code?: string) {
  if (code === 'DESTINATION_EXISTS') return 'A file with this name already exists.';
  if (code === 'UNSUPPORTED_PLATFORM') return 'Export requires macOS 14 or newer.';
  if (code === 'EXPORT_NAME_INVALID' || code === 'INVALID_EXPORT_NAME') return 'Choose a different file name.';
  return 'Could not export this artboard. Try again.';
}
export function ExportPanel({ store, state, currentArtboardRequest = 0, canvasPresentation }: { store: StudioStore; state: StudioState; currentArtboardRequest?: number; canvasPresentation?: CanvasPresentation | undefined }) {
  const [format, setFormat] = useState<'png' | 'pdf'>('png'); const [scale, setScale] = useState('1');
  const [scope, setScope] = useState('current'); const [selected, setSelected] = useState<string[]>([]); const [destination, setDestination] = useState('');
  useEffect(() => { if (currentArtboardRequest) setScope('current'); }, [currentArtboardRequest]);
  const busy = useRef(false);
  const [choosing, setChoosing] = useState(false); const [checking, setChecking] = useState(false); const [reachable, setReachable] = useState(false); const [connectionIssue, setConnectionIssue] = useState(''); const [recovery, setRecovery] = useState('');
  const [pending, setPending] = useState<ExportRequest>(); const [report, setReport] = useState<CapturedReport>(); const [error, setError] = useState(''); const [unsupported, setUnsupported] = useState(false);
  const [previousReport, setPreviousReport] = useState<CapturedReport>(); const [collision, setCollision] = useState<Collision>(); const [editingName, setEditingName] = useState(false); const [name, setName] = useState('');
  const boards = state.manifest?.variants.flatMap(variant => variant.artboards) ?? [];
  const ids = scope === 'all' ? boards.map(board => board.id) : scope === 'selected' ? boards.filter(board => selected.includes(board.id)).map(board => board.id) : state.active ? [state.active.id] : [];
  const board = boards.find(item => item.id === ids[0]);
  const generatedName = exportStem(state.manifest?.name, board?.name ?? state.active?.name, scope !== 'all' && ids.length === 1);
  const key = JSON.stringify([format, scale, scope, ids, destination, state.manifest?.name, ids.map(id => boards.find(item => item.id === id)?.name), generatedName, format === 'pdf' && scope === 'all' ? canvasPresentation : undefined]);
  const choices = useRef({ key, epoch: 0 });
  if (choices.current.key !== key) choices.current = { key, epoch: choices.current.epoch + 1 };
  const currentCollision = collision?.key === key ? collision : undefined;
  const invalidate = () => { setCollision(undefined); setEditingName(false); };
  useEffect(() => { setCollision(undefined); setEditingName(false); }, [key]);
  const blocked = state.manifest?.readOnly ? 'Upgrade DesignCanvas before exporting this newer task.' : !state.briefConfirmed ? 'Confirm the brief before exporting artboards.' : !state.active ? 'Open an artboard to export.' : connectionIssue ? connectionIssue : state.status === 'offline' ? 'Cannot reach the local DesignCanvas service. Check the connection before exporting.' : state.status === 'conflict' ? 'Review the conflicting edit before exporting.' : state.textDraftDirty ? 'Finish or cancel the local draft before exporting.' : state.pending || state.status === 'saving' ? 'Wait for the current edit to save before exporting.' : '';
  const connectionFailure = (detail: { code?: string }) => {
    if (detail.code === 'NETWORK_ERROR') setConnectionIssue(lostConnection);
    else if (['SESSION_EXPIRED', 'FORBIDDEN', 'SESSION_CHANGED'].includes(detail.code ?? '')) setConnectionIssue('Reopen this design task through your agent to restore access.');
  };
  const choose = async () => {
    if (busy.current || blocked || unsupported) return;
    busy.current = true; setChoosing(true); setError('');
    try { const result = await store.client.chooseExportDirectory(); if (result.directory !== null) { invalidate(); setDestination(result.directory); } }
    catch (failure) { const detail = failure as { code?: string }; connectionFailure(detail); setError(detail.code === 'NETWORK_ERROR' ? lostConnection : detail.code === 'UNSUPPORTED_PLATFORM' ? failureReason(detail.code) : 'Could not choose a folder. Try again.'); if (detail.code === 'UNSUPPORTED_PLATFORM') setUnsupported(true); }
    finally { busy.current = false; setChoosing(false); }
  };
  const checkConnection = async () => {
    if (busy.current) return;
    busy.current = true; setChecking(true); setRecovery(''); setReachable(false);
    try {
      await store.client.probeConnection(); setReachable(true); setConnectionIssue(''); setError('');
      const current = store.snapshot();
      setRecovery(current.textDraftDirty || current.pending || current.status === 'conflict' || current.status === 'saving' ? 'The service is reachable. Finish or review your draft or pending edit before exporting.' : 'The service is reachable. Your editor state is preserved.');
    } catch (failure) {
      const detail = failure as { code?: string }; connectionFailure(detail); setError('');
      setRecovery('Keep this page open to preserve local drafts. Ask your agent to reopen this design task.');
    } finally { busy.current = false; setChecking(false); }
  };
  const run = async (request: ExportRequest, overwrite = false) => {
    if (blocked || busy.current || !request.artboardIds.length || !request.outputDirectory.startsWith('/')) return;
    const choiceEpoch = choices.current.epoch;
    if (report && savedCount(report.data)) setPreviousReport(report);
    setReport(undefined); invalidate(); busy.current = true; setPending(request); setError(''); setRecovery('');
    const receive = (data: ExportReport, code?: string) => {
      const captured = { data, request }; setReport(captured);
      const uncertain = code === 'ROLLBACK_FAILED' || code === 'CLEANUP_FAILED' || !!data.cleanupError || !!data.affectedDestinations?.length;
      if (uncertain) setError(uncertainFiles);
      const blockedFiles = data.results.some(item => !item.ok && item.error?.code === 'DESTINATION_EXISTS');
      const metadataConflict = code === 'EXPORT_METADATA_CONFLICT' || (!!data.manifestError && data.manifestError.code === 'MANIFEST_WRITE_FAILED' && !!data.conflicts?.length);
      if (!uncertain && choices.current.epoch === choiceEpoch && (blockedFiles || metadataConflict)) {
        const conflictingFile = data.results.find(item => !item.ok && item.error?.code === 'DESTINATION_EXISTS' && item.destination)?.destination.split(/[\\/]/u).at(-1);
        const filename = conflictingFile || `${request.exportName.toLowerCase() === 'export' ? 'export' : request.exportName}.pdf`;
        setCollision({ request, key, replace: blockedFiles && code !== 'EXPORT_METADATA_CONFLICT', message: code === 'EXPORT_METADATA_CONFLICT' || metadataConflict && !blockedFiles ? 'This name is used by another export. Choose Save as.' : request.format === 'pdf' ? `${filename} already exists.` : 'Images with these names already exist.' });
      }
      if (savedCount(data) === data.results.length && data.results.length && !uncertain) setPreviousReport(undefined);
    };
    try { receive(await store.client.command<ExportReport>(`export ${request.format}`, { outputDirectory: request.outputDirectory, ...(request.format === 'png' ? { scale: request.scale } : {}), artboardIds: request.artboardIds, exportName: request.exportName, includeManifest: false, ...(request.format === 'pdf' ? { pdfLayout: request.pdfLayout, ...(request.canvasPresentation ? { canvasPresentation: request.canvasPresentation } : {}) } : {}), overwrite })); }
    catch (failure) {
      const detail = failure as { code?: string; details?: ExportReport }; connectionFailure(detail);
      if (detail.details && Array.isArray(detail.details.results)) receive(detail.details, detail.code);
      else if (detail.code === 'EXPORT_METADATA_CONFLICT') { if (choices.current.epoch === choiceEpoch) setCollision({ request, key, replace: false, message: 'This name is used by another export. Choose Save as.' }); }
      else setError(detail.code === 'NETWORK_ERROR' ? lostConnection : ['SESSION_EXPIRED', 'FORBIDDEN', 'SESSION_CHANGED'].includes(detail.code ?? '') ? 'Reopen this design task through your agent to restore access.' : detail.code === 'ROLLBACK_FAILED' || detail.code === 'CLEANUP_FAILED' ? uncertainFiles : detail.code === 'UNSUPPORTED_PLATFORM' ? failureReason(detail.code) : 'Export could not finish. Try again.');
      if (detail.code === 'UNSUPPORTED_PLATFORM') setUnsupported(true);
    } finally { busy.current = false; setPending(undefined); }
  };
  const disabled = !!blocked || unsupported || choosing || checking || !!pending;
  const folderName = destination.split('/').filter(Boolean).at(-1) ?? '/';
  const stem = normalizedName(name, format); const nameValid = validName(stem);
  const failed = report?.data.results.filter(item => !item.ok && item.error?.code !== 'DESTINATION_EXISTS') ?? [];
  const feedback = pending ? `Exporting ${pending.artboardIds.length} ${pending.artboardIds.length === 1 ? 'artboard' : 'artboards'}…` : error || blocked || (report ? outcome(report) : '');
  return <section className="export-panel" aria-label="Export"><fieldset disabled={!!pending || choosing || checking}>
    <label>Export format<select aria-label="Export format" value={format} onChange={event => { invalidate(); setFormat(event.target.value as 'png' | 'pdf'); }}><option value="png">PNG</option><option value="pdf">PDF</option></select></label>
    {format === 'png' && <label>PNG scale<select aria-label="PNG scale" value={scale} onChange={event => { invalidate(); setScale(event.target.value); }}>{['1', '2', '3'].map(value => <option key={value} value={value}>{value}×</option>)}</select></label>}
    <label>Export scope<select aria-label="Export scope" value={scope} onChange={event => { invalidate(); setScope(event.target.value); }}><option value="current">Current artboard</option><option value="selected">Selected artboards</option><option value="all">All artboards</option></select></label>
    {scope === 'selected' && <div className="export-board-selection">{boards.map(board => <label key={board.id}><input type="checkbox" aria-label={`Export ${board.name}`} checked={selected.includes(board.id)} onChange={event => { invalidate(); setSelected(previous => event.target.checked ? [...previous, board.id] : previous.filter(id => id !== board.id)); }} />{board.name}</label>)}</div>}
    <div className="export-destination"><span>Export folder</span><button type="button" className="export-choose" title={destination || undefined} aria-label={choosing ? 'Choosing folder…' : destination ? `Change folder, ${folderName}` : 'Choose folder'} aria-description={destination || undefined} disabled={disabled} onClick={() => { void choose(); }}>{destination ? <><Icon name="folder" /><span className="export-folder-name">{folderName}</span><span className="export-folder-change">{choosing ? 'Choosing…' : 'Change…'}</span></> : choosing ? 'Choosing folder…' : 'Choose folder'}</button></div>
    <button type="button" className="export-primary" disabled={disabled || !ids.length || !destination.startsWith('/')} onClick={() => { void run({ format, scale: Number(scale), outputDirectory: destination, artboardIds: [...ids], exportName: generatedName, ...(format === 'pdf' ? { pdfLayout: scope === 'all' ? 'canvas' : 'pages', ...(scope === 'all' && canvasPresentation ? { canvasPresentation: { ...canvasPresentation } } : {}) } : {}) }); }}>{pending ? `Exporting ${pending.format.toUpperCase()}…` : `Export ${format.toUpperCase()}`}</button>
    {!blocked && !destination && <p>Choose a folder, then export.</p>}{!blocked && !ids.length && <p>Select at least one artboard to export.</p>}
  </fieldset>
    {feedback && <div className="export-feedback" role="status" aria-label="Export progress">{feedback}</div>}
    {error === uncertainFiles && report && savedCount(report.data) > 0 && <p>{outcome(report)}</p>}
    {currentCollision && <div className="export-collision"><p>{currentCollision.message}</p>{editingName ? <form onSubmit={event => { event.preventDefault(); if (!disabled && nameValid) void run({ ...currentCollision.request, exportName: stem }); }} onKeyDown={event => { if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); setEditingName(false); } }}>
      <label>{format === 'pdf' ? 'File name' : 'Image name prefix'}<span className="export-name"><input aria-label={format === 'pdf' ? 'File name' : 'Image name prefix'} autoFocus value={name} disabled={disabled} aria-invalid={!nameValid} aria-describedby={!nameValid ? 'export-name-hint' : undefined} onChange={event => setName(event.target.value)} />{format === 'pdf' && <span>.pdf</span>}</span></label>
      {!nameValid && <p id="export-name-hint">Choose a shorter name without slashes or special characters.</p>}
      <div className="export-actions"><button type="button" disabled={disabled} onClick={() => setEditingName(false)}>Cancel</button><button className="export-action-primary" type="submit" disabled={disabled || !nameValid}>Save</button></div>
    </form> : <div className="export-actions">{currentCollision.replace && <button className="export-action-primary" type="button" disabled={disabled} onClick={() => { void run(currentCollision.request, true); }}>Replace</button>}<button className="export-action-primary" type="button" disabled={disabled} onClick={() => { setName(nextExportName(currentCollision.request.exportName)); setEditingName(true); }}>Save as…</button></div>}</div>}
    {!!failed.length && <details className="export-failures"><summary>View failed artboards</summary><ul>{failed.map(item => <li key={item.artboardId}>{boards.find(board => board.id === item.artboardId)?.name ?? 'Artboard'}: {failureReason(item.error?.code)}</li>)}</ul></details>}
    {previousReport && <p className="export-previous" aria-label="Previous export">{previousOutcome(previousReport)}</p>}
    {(connectionIssue || state.status === 'offline' || reachable) && <div className="export-recovery"><button type="button" disabled={checking || choosing || !!pending} onClick={() => { void checkConnection(); }}>{checking ? 'Checking connection…' : 'Check connection'}</button>{recovery && <p>{recovery}</p>}</div>}
  </section>;
}
