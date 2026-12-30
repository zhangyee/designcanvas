import type { TextDraft } from '../editor/text-draft.js';
import { useEffect, useId, useRef, useState, type ChangeEvent, type KeyboardEvent } from 'react';
/** A draft belongs to one canonical context. Blur/Enter commits; Escape and refresh discard it. */
export function PropertyField({ label, value, context, disabled, commit, type = 'text', unit, swatch, multiline = false, textEditing }: {
  label: string; value: string; context: unknown; disabled: boolean; commit: (value: string) => Promise<unknown> | void;
  textEditing?: (onClose: (submitted: boolean) => void) => TextDraft;
  type?: 'text' | 'number'; unit?: string; swatch?: boolean; multiline?: boolean;
}) {
  const hintId = useId();
  const session = useRef<TextDraft | undefined>(undefined);
  const usesTextSession = Boolean(textEditing);
  const blocked = disabled && !usesTextSession;
  useEffect(() => () => { session.current?.cancel(); session.current = undefined; }, [context]);
  const [draft, setDraft] = useState<string>();
  const inputValue = draft ?? value;
  const live = useRef({ context, disabled }); live.current = { context, disabled };
  useEffect(() => setDraft(undefined), [context, blocked]);
  useEffect(() => { if (usesTextSession) setDraft(undefined); }, [usesTextSession, value]);
  const finish = async () => {
    if (textEditing) { const current = session.current; session.current = undefined; if (current && !await current.commit()) setDraft(undefined); return; }
    setDraft(undefined);
    if (live.current.context === context && !live.current.disabled && draft !== undefined && draft !== value) await commit(draft);
  };
  const props = { 'aria-label': label, 'aria-describedby': textEditing ? hintId : undefined, value: inputValue, disabled, onChange: (event: ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => { setDraft(event.target.value); if (textEditing) { session.current ??= textEditing(submitted => { session.current = undefined; if (!submitted) setDraft(undefined); }); session.current.preview(event.target.value); } }, onBlur: () => { void finish(); }, onKeyDown: (event: KeyboardEvent<HTMLInputElement | HTMLTextAreaElement>) => {
    if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); setDraft(undefined); session.current?.cancel(); session.current = undefined; }
    if (textEditing && !event.nativeEvent.isComposing && (event.key === 'Tab' || (event.key === 'Enter' && (event.metaKey || event.ctrlKey)))) { if (event.key !== 'Tab') event.preventDefault(); event.stopPropagation(); void finish(); }
    if (event.key === 'Enter' && !multiline) { event.preventDefault(); event.currentTarget.blur(); }
  } };
  return <span className={`property-control${swatch ? ' property-color' : ''}${textEditing ? ' property-text' : ''}`}>{swatch && <i aria-hidden="true" style={{ backgroundColor: value }} />}{multiline ? <textarea {...props} /> : <input {...props} type={type} />}{textEditing && <small id={hintId} aria-live="polite">{inputValue !== value ? 'Unsaved text · ' : ''}Cmd/Ctrl+Enter or Tab to save · Esc to cancel</small>}{unit && <span className="property-unit">{unit}</span>}</span>;
}
