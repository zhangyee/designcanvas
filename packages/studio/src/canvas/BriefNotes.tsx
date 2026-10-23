/** Derived parent chrome only: these notes never enter a design projection. */
export function BriefNotes({ assumptions }: { assumptions: string[] }) {
  return <div className="dc-brief-notes">{assumptions.map((assumption, index) => <aside role="note" aria-label={`Brief assumption ${index + 1}`} className="dc-postit" key={index}><strong>Brief assumption</strong><div>{assumption}</div></aside>)}</div>;
}
