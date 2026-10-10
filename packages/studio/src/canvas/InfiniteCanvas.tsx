import { useRef, useState } from 'react';
import type { StudioStore, StudioState } from '../state/studio-store.js';
import { ArtboardEditor } from '../editor/ArtboardEditor.js';
import { VirtualArtboard } from './VirtualArtboard.js';
import { moveArtboard, record } from '../editor/commands.js';
import { snapArtboard } from './geometry.js';
import type { SnapGuide } from './geometry.js';
export function InfiniteCanvas({ store, state }: { store: StudioStore; state: StudioState }) {
  const [zoom, setZoom] = useState(1); const host = useRef<HTMLDivElement>(null);
  const [pan, setPan] = useState({ x: 24, y: 24 }); const drag = useRef<{ x: number; y: number } | undefined>(undefined);
  const [temporary, setTemporary] = useState<{ id: string; x: number; y: number }>();
  const [guides, setGuides] = useState<SnapGuide[]>([]);
  const boardDrag = useRef<{ id: string; x: number; y: number; startX: number; startY: number } | undefined>(undefined);
  const snap = (id: string, x: number, y: number) => {
    const document = state.artboards[id]!;
    const others = (state.manifest?.variants.flatMap(variant => variant.artboards) ?? []).flatMap((board, index) => {
      const other = state.artboards[board.id]; if (!other || board.id === id) return [];
      const coordinates = other.projectData.dcCanvas;
      return [{ x: record(coordinates) && typeof coordinates.x === 'number' ? coordinates.x : index * 840, y: record(coordinates) && typeof coordinates.y === 'number' ? coordinates.y : 0, width: other.width, height: other.height }];
    });
    return snapArtboard({ x, y, width: document.width, height: document.height }, others, 5 / zoom);
  };
  const fit = () => {
    if (!state.active || !host.current) return;
    const nextZoom = Math.max(.1, Math.min((host.current.clientWidth - 48) / state.active.width, (host.current.clientHeight - 100) / state.active.height, 1));
    const index = state.manifest?.variants.flatMap(variant => variant.artboards).findIndex(board => board.id === state.active!.id) ?? 0;
    const coordinates = state.active.projectData.dcCanvas;
    const x = record(coordinates) && typeof coordinates.x === 'number' ? coordinates.x : index * 840;
    const y = record(coordinates) && typeof coordinates.y === 'number' ? coordinates.y : 0;
    setZoom(nextZoom); setPan({ x: 24 - x * nextZoom, y: 24 - y * nextZoom });
  };
  return <section className="studio-canvas" aria-label="Design canvas"><div className="canvas-tools"><button onClick={() => setZoom(value => Math.max(.1, value / 1.2))}>Zoom out</button><span>{Math.round(zoom * 100)}%</span><button onClick={() => setZoom(value => Math.min(3, value * 1.2))}>Zoom in</button><button onClick={fit}>Fit</button></div>
    <div ref={host} className="canvas-viewport" onPointerDown={event => { if (event.button === 1 || event.target === event.currentTarget) { drag.current = { x: event.clientX - pan.x, y: event.clientY - pan.y }; event.currentTarget.setPointerCapture(event.pointerId); } }} onPointerMove={event => { if (drag.current) setPan({ x: event.clientX - drag.current.x, y: event.clientY - drag.current.y }); }} onPointerUp={() => { drag.current = undefined; }} onWheel={event => { if (!event.ctrlKey && !event.metaKey) setPan(value => ({ x: value.x - event.deltaX, y: value.y - event.deltaY })); }}>
      <div className="canvas-world" style={{ transform: `translate(${pan.x}px,${pan.y}px) scale(${zoom})` }}>
        {state.manifest?.variants.flatMap(variant => variant.artboards).map((board, index) => {
          const document = state.artboards[board.id]; const coordinates = document?.projectData.dcCanvas;
          const x = temporary?.id === board.id ? temporary.x : record(coordinates) && typeof coordinates.x === 'number' ? coordinates.x : index * 840;
          const y = temporary?.id === board.id ? temporary.y : record(coordinates) && typeof coordinates.y === 'number' ? coordinates.y : 0;
          return <article key={board.id} data-dc-artboard={board.id} className="canvas-artboard" style={{ position: 'absolute', left: x, top: y }}><h3 aria-label={`Move artboard ${board.name}`} onPointerDown={event => {
            if (!document || state.pending) return; store.begin(); boardDrag.current = { id: board.id, x, y, startX: event.clientX, startY: event.clientY }; event.currentTarget.setPointerCapture(event.pointerId); event.stopPropagation();
          }} onPointerMove={event => { const moving = boardDrag.current; if (moving) { const next = snap(moving.id, moving.x + (event.clientX - moving.startX) / zoom, moving.y + (event.clientY - moving.startY) / zoom); setTemporary({ id: moving.id, x: next.x, y: next.y }); setGuides(next.guides); } }} onPointerUp={event => {
            const moving = boardDrag.current; if (!moving || !document) return; boardDrag.current = undefined; setTemporary(undefined); setGuides([]); const next = snap(moving.id, moving.x + (event.clientX - moving.startX) / zoom, moving.y + (event.clientY - moving.startY) / zoom); const nextX = next.x; const nextY = next.y;
            if (nextX === moving.x && nextY === moving.y) store.cancel(); else void store.end([{ type: 'artboard.replace', artboard: moveArtboard(document, nextX, nextY) }]);
          }}>{board.name}</h3>{state.active?.id === board.id ? <ArtboardEditor document={state.active} store={store} selected={state.selected} /> : <VirtualArtboard document={document} name={board.name} width={document?.width} height={document?.height} url={`${store.client.projectionUrl(board.id)}?revision=${state.projectionVersions[board.id] ?? 0}`} activate={() => { void store.activate(board.id); }} />}</article>;
        })}
        {guides.map(guide => <div key={guide.axis} data-testid="artboard-snap-guide" aria-hidden="true" style={{ position: 'absolute', pointerEvents: 'none', background: '#e348a0', zIndex: 5, ...(guide.axis === 'x' ? { left: guide.position, top: -1000, width: 1 / zoom, height: 4000 } : { top: guide.position, left: -1000, height: 1 / zoom, width: 4000 }) }} />)}
      </div>
    </div>
    {state.manifest && !state.manifest.variants.some(variant => variant.artboards.length) && <p>{state.briefConfirmed ? 'No artboards yet. Create an artboard from the navigation panel.' : 'No artboards yet. Confirm the design brief before generating artboards.'}</p>}
  </section>;
}
