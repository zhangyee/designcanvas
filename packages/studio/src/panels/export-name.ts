const encoder = new TextEncoder();
function clip(value: string, bytes = 200) {
  let result = ''; let used = 0;
  for (const character of value) {
    const size = encoder.encode(character).length;
    if (used + size > bytes) break;
    result += character; used += size;
  }
  return result;
}
function clean(value: string | undefined, fallback: string) {
  return (value ?? '').replace(/[\\/\u0000-\u001f\u007f-\u009f:*?"<>|]/gu, ' ').replace(/\s+/gu, ' ').replace(/^[. ]+|[. ]+$/gu, '').replace(/\.pdf$/i, '').replace(/[. ]+$/gu, '') || fallback;
}
/** Human names remain Unicode; bound the stem without cutting a code point. */
export function exportStem(taskName: string | undefined, boardName?: string, single = false) {
  const task = clean(taskName, 'Design'); const board = clean(boardName, 'Artboard');
  return clip(single && task !== board ? `${task} - ${board}` : task).replace(/[. ]+$/gu, '');
}
export function nextExportName(stem: string) {
  const match = /^(.*) \((\d+)\)$/.exec(stem);
  const suffix = match ? ` (${BigInt(match[2]!) + 1n})` : ' (2)';
  // A user-supplied numeric suffix can itself fill the entire name budget.
  const boundedSuffix = encoder.encode(suffix).length < 200 ? suffix : ' (2)';
  return clip(match ? match[1]! : stem, 200 - encoder.encode(boundedSuffix).length).replace(/[. ]+$/gu, '') + boundedSuffix;
}
