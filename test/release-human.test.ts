import { spawnSync } from 'node:child_process';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { expect, it } from 'vitest';

const ids = ['brief-confirmation', 'current-conversation-iab', 'annotation-element', 'annotation-region', 'annotation-artboard', 'no-action-before-send', 'sent-cli-mutation', 'sse-refresh', 'png-and-mixed-pdf', 'restart-reopen', 'application-source-unchanged', 'physical-intel'];
it.each(['UNRUN', 'BLOCKED', 'FAIL', 'PASS-without-evidence'])('blocks publication with incomplete real-human evidence: %s', async status => {
  const directory = await mkdtemp(join(tmpdir(), 'designcanvas-human-gate-'));
  try { const checklist = join(directory, 'checklist.md'); await writeFile(checklist, '```json\n' + JSON.stringify({ schemaVersion: 1, releaseVersion: '0.1.0', reviewer: 'Human', codexAppVersion: 'Recorded', codexBuild: 'Recorded', iabVersion: 'Recorded', armMacOS: 'Recorded', intelMacOS: 'Recorded', nodeVersion: '24', npmVersion: '11.9.0', sourceRevision: 'a'.repeat(40), cases: ids.map(id => ({ id, status: status === 'PASS-without-evidence' ? 'PASS' : status, evidence: '' })) }) + '\n```');
    const result = spawnSync(process.execPath, [resolve('scripts/check-release-gates.mjs'), '--checklist', checklist, '--version', '0.1.0'], { encoding: 'utf8' }); expect(result.status).toBe(1); expect(JSON.parse(result.stdout)).toMatchObject({ ok: false, error: { code: 'HUMAN_RELEASE_GATE_BLOCKED' } });
  } finally { await rm(directory, { recursive: true, force: true }); }
});

it('rejects a fabricated all-PASS receipt for a different release source under GITHUB_SHA', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'designcanvas-human-gate-'));
  try {
    const checklist = join(directory, 'checklist.md');
    await writeFile(checklist, '```json\n' + JSON.stringify({ schemaVersion: 1, releaseVersion: '0.1.0', reviewer: 'Human', codexAppVersion: 'Recorded', codexBuild: 'Recorded', iabVersion: 'Recorded', armMacOS: 'Recorded', intelMacOS: 'Recorded', nodeVersion: '24', npmVersion: '11.9.0', sourceRevision: 'a'.repeat(40), cases: ids.map(id => ({ id, status: 'PASS', evidence: 'Immutable human evidence record' })) }) + '\n```');
    const result = spawnSync(process.execPath, [resolve('scripts/check-release-gates.mjs'), '--checklist', checklist, '--version', '0.1.0'], { encoding: 'utf8', env: { ...process.env, GITHUB_SHA: 'b'.repeat(40) } });
    expect(result.status, result.stdout).toBe(1);
    expect(JSON.parse(result.stdout)).toMatchObject({ ok: false, error: { code: 'HUMAN_RELEASE_GATE_BLOCKED' } });
  } finally { await rm(directory, { recursive: true, force: true }); }
});
