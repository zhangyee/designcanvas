// A deterministic checklist over explicit conversation evidence, not an NLP authorizer.
import { readFileSync } from 'node:fs';

const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const text = value => typeof value === 'string' && value.trim().length > 0;
const evidence = value => object(value) && text(value.messageId) && text(value.quote);
const result = (next, fields = {}) => ({ schemaVersion: 1, next, cliCalls: [], assetActions: [], applicationAuthorized: false, canonicalWriteChannel: 'cli', ...fields });

export function evaluate(input) {
  if (!object(input) || input.schemaVersion !== 1 || !evidence(input.request)) return result('clarify-request');
  if (input.intent === 'coding') return result('ordinary-coding');
  if (input.intent === 'implement') {
    const target = input.target;
    if (!object(target) || !['task', 'snapshot'].includes(target.kind) || !text(target.id) || target.namedByUser !== true || target.resolved !== true) return result('name-implementation-target');
    return result('implement', { applicationAuthorized: true, target });
  }
  if (input.intent !== 'design') return result('clarify-request');
  if (input.contextInspected !== true) return result('inspect-project');
  if (!Array.isArray(input.missingAssets)) return result('choose-assets');
  const missing = input.missingAssets;
  if (missing.some(asset => !object(asset) || !text(asset.purpose) || !['network-search', 'imagegen', 'placeholder'].includes(asset.selection) || !evidence(asset.evidence) || Object.hasOwn(asset, 'choices'))) return result('choose-assets');
  if (new Set(missing.map(asset => asset.purpose.trim())).size !== missing.length) return result('choose-assets');
  const assetActions = missing.map(asset => ({ purpose: asset.purpose, mode: asset.selection }));
  const brief = input.brief;
  if (!object(brief) || brief.written !== true || brief.shown !== true || !text(input.taskId) || brief.taskId !== input.taskId || !Number.isSafeInteger(brief.revision) || brief.revision < 0) return result('write-brief', { cliCalls: ['brief set', 'brief show'], assetActions });
  const confirmation = input.confirmation;
  if (!object(confirmation) || confirmation.taskId !== input.taskId || confirmation.briefRevision !== brief.revision || !evidence(confirmation.evidence)) return result('confirm-brief');
  return result('generate', { cliCalls: ['brief set', 'variant create', 'artboard create', 'artboard list', 'task show', 'snapshot create', 'open'] });
}

try { process.stdout.write(`${JSON.stringify(evaluate(JSON.parse(readFileSync(0, 'utf8'))))}\n`); }
catch { process.stdout.write(`${JSON.stringify(result('invalid-input'))}\n`); process.stderr.write('Expected one JSON evidence object on stdin\n'); process.exitCode = 1; }
