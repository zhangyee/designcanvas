import { useEffect, useRef, useState, type ChangeEvent, type KeyboardEvent } from 'react';
/** A draft belongs to one canonical context. Blur/Enter commits; Escape and refresh discard it. */
export function PropertyField({ label, value, context, disabled, commit, type = 'text', unit, swatch, multiline = false }: {
  label: string; value: string; context: unknown; disabled: boolean; commit: (value: string) => Promise<unknown> | void;
  type?: 'text' | 'number'; unit?: string; swatch?: boolean; multiline?: boolean;
}) {
  const [draft, setDraft] = useState(value); const live = useRef({ context, value, disabled }); live.current = { context, value, disabled };
  useEffect(() => setDraft(value), [context, value, disabled]);
  const finish = async () => {
    if (live.current.context !== context || live.current.disabled || draft === value) { setDraft(live.current.value); return; }
    const submitted = draft;
    // Revert immediately to the authoritative display; the next canonical render supplies success.
    setDraft(value); await commit(submitted);
  };
  const props = { 'aria-label': label, value: draft, disabled, onChange: (event: ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => setDraft(event.target.value), onBlur: () => { void finish(); }, onKeyDown: (event: KeyboardEvent<HTMLInputElement | HTMLTextAreaElement>) => {
    if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); setDraft(value); }
    if (event.key === 'Enter' && !multiline) { event.preventDefault(); event.currentTarget.blur(); }
  } };
  return <span className={`property-control${swatch ? ' property-color' : ''}`}>{swatch && <i aria-hidden="true" style={{ backgroundColor: value }} />}{multiline ? <textarea {...props} /> : <input {...props} type={type} />}{unit && <span className="property-unit">{unit}</span>}</span>;
}
