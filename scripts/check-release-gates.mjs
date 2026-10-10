import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ids = ['brief-confirmation', 'current-conversation-iab', 'annotation-element', 'annotation-region', 'annotation-artboard', 'no-action-before-send', 'sent-cli-mutation', 'sse-refresh', 'png-and-mixed-pdf', 'restart-reopen', 'application-source-unchanged', 'physical-intel'];
try {
  const args = process.argv.slice(2); let checklist = resolve(dirname(fileURLToPath(import.meta.url)), '../docs/release/iab-alpha-checklist.md'); let version = JSON.parse(readFileSync(resolve(dirname(fileURLToPath(import.meta.url)), '../packages/cli/package.json'), 'utf8')).version;
  for (let index = 0; index < args.length; index++) { if (args[index] === '--checklist' && args[index + 1]) checklist = resolve(args[++index]); else if (args[index] === '--version' && args[index + 1]) version = args[++index]; else throw new Error('Invalid human gate option'); }
  const source = readFileSync(checklist, 'utf8'); const sections = [...source.matchAll(/```json\s*([\s\S]*?)\s*```/g)]; if (sections.length !== 1) throw new Error('One recorded human receipt is required');
  const receipt = JSON.parse(sections[0][1]);
  if (receipt.schemaVersion !== 1 || receipt.releaseVersion !== version || !/^[a-f0-9]{40}$/.test(receipt.sourceRevision ?? '') || ['reviewer', 'codexAppVersion', 'codexBuild', 'iabVersion', 'armMacOS', 'intelMacOS', 'nodeVersion', 'npmVersion'].some(key => typeof receipt[key] !== 'string' || !receipt[key].trim() || /^(UNRUN|BLOCKED|unknown)$/i.test(receipt[key].trim()))) throw new Error('Release version, reviewer, build and both hardware environments must be recorded');
  if (!Array.isArray(receipt.cases) || receipt.cases.length !== ids.length || new Set(receipt.cases.map(item => item.id)).size !== ids.length || ids.some(id => !receipt.cases.some(item => item.id === id && item.status === 'PASS' && typeof item.evidence === 'string' && item.evidence.trim().length > 0))) throw new Error('Every real IAB/physical Intel case must have human-recorded PASS evidence');
  process.stdout.write(JSON.stringify({ schemaVersion: 1, ok: true, releaseVersion: version, cases: ids }) + '\n');
} catch {
  process.stdout.write(JSON.stringify({ schemaVersion: 1, ok: false, error: { code: 'HUMAN_RELEASE_GATE_BLOCKED', message: 'Real Codex IAB and physical Intel evidence is incomplete; do not publish' } }) + '\n'); process.exitCode = 1;
}
