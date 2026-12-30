const commentActions = {
  edit: 'M3 10.5 10.7 2.8a1.6 1.6 0 0 1 2.3 2.3L5.3 12.8 2 14l1-3.5Zm6.5-6.5 2.3 2.3',
  check: 'm3 8 3.4 3.4L13 4.8',
  copy: 'M6 5h6.5A1.5 1.5 0 0 1 14 6.5v6a1.5 1.5 0 0 1-1.5 1.5H6a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1ZM11 2H3.5A1.5 1.5 0 0 0 2 3.5V11',
  trash: 'M2.5 4h11m-7.5 0V2h4v2m2.5 0-.7 9.2a.9.9 0 0 1-.9.8H5.1a.9.9 0 0 1-.9-.8L3.5 4M6.5 7v4m3-4v4',
};

const paths = {
  previous: 'm10 3-5 5 5 5',
  next: 'm6 3 5 5-5 5',
  back: 'M14 8H2m5-5L2 8l5 5',
  restart: 'M2 2v4h4M2.4 5.8a5.7 5.7 0 1 1 .2 5',
  fit: 'M2 6V3h3m6 0h3v3m0 4v3h-3m-6 0H2v-3M5 6h6v4H5Z',
  ...commentActions, folder: 'M2 4h5l2 2h5v7H2ZM2 4V3h5l2 2h5v1', text: 'M2 3h12M8 3v11M5 14h6M2 3v2M14 3v2', note: 'M2 2h12v8l-4 4H2ZM10 14v-4h4', comment: 'M2 2h12v9H6l-4 3Z', group: 'M2 2h5v5H2ZM9 2h5v5H9ZM2 9h5v5H2ZM9 9h5v5H9Z', layer: 'm8 2 6 6-6 6-6-6Z', artboard: 'M3 1v14M13 1v14M1 3h14M1 13h14', visible: 'M1 8s3-5 7-5 7 5 7 5-3 5-7 5-7-5-7-5Zm5 0a2 2 0 1 0 4 0 2 2 0 1 0-4 0', hidden: 'm2 2 12 12M1 8s3-5 7-5 7 5 7 5-3 5-7 5-7-5-7-5Z', locked: 'M3 7h10v7H3ZM5 7V4a3 3 0 0 1 6 0v3', unlocked: 'M3 7h10v7H3ZM5 7V4a3 3 0 0 1 6 0', down: 'm4 6 4 4 4-4', select: 'm3 2 10 6-5 1-2 5Z', hand: 'M5 8V4a1 1 0 0 1 2 0v3-5a1 1 0 0 1 2 0v5-4a1 1 0 0 1 2 0v5-2a1 1 0 0 1 2 0v4c0 4-2 5-5 5-2 0-3-1-4-3L2 8c-1-2 1-3 3 0Z', undo: 'M5 3 2 6l3 3M2 6h7a4 4 0 0 1 0 8', redo: 'm11 3 3 3-3 3M14 6H7a4 4 0 0 0 0 8', properties: 'M2 2h12v12H2ZM9 2v12', play: 'm4 2 9 6-9 6Z', export: 'M8 2v9m-4-4 4 4 4-4M2 12v2h12v-2', close: 'm4 4 8 8M12 4l-8 8', minus: 'M3 8h10', plus: 'M3 8h10M8 3v10' };

export function Icon({ name }: { name: keyof typeof paths | 'grip' | 'more' | 'expand' }) {
  if (name === 'grip') return <svg aria-hidden="true" width="9" height="13" viewBox="0 0 9 13" fill="currentColor">{[2,6.5,11].flatMap(y => [2,7].map(x => <circle key={`${x}:${y}`} cx={x} cy={y} r="1.1" />))}</svg>;
  if (name === 'more') return <svg aria-hidden="true" width="12" height="12" viewBox="0 0 12 12" fill="currentColor">{[2.5,6,9.5].map(x => <circle key={x} cx={x} cy="6" r="1.1" />)}</svg>;
  if (name === 'expand') return <svg aria-hidden="true" width="12" height="12" viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round"><path d="M7 1h4v4M5 11H1V7M11 1L7.5 4.5M1 11l3.5-3.5" /></svg>;
  return <svg aria-hidden="true" width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round"><path d={paths[name]} /></svg>;
}
