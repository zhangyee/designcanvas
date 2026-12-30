import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFile, mkdir, mkdtemp, stat, writeFile, rm } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { expect, it } from 'vitest';
import { humanReceipt, releaseRevision, releaseTarballSha, releaseSkillZipSha, releaseBundleDigest, releaseRuntimeDigest, coldStartEvidence } from './fixtures/release-receipt.js';

const ids = ['brief-confirmation', 'orca-studio-host', 'comment-element', 'comment-region', 'comment-artboard', 'comment-private-sidecar', 'revision-checked-cli-mutation', 'sse-refresh', 'png-and-mixed-pdf', 'restart-reopen', 'application-source-unchanged', 'physical-intel', 'minimum-macos', 'claude-design-skill'];
it.each(['UNRUN', 'BLOCKED', 'FAIL', 'PASS-without-evidence'])('blocks publication with incomplete real-human evidence: %s', async status => {
  const directory = await mkdtemp(join(tmpdir(), 'designcanvas-human-gate-'));
  try { const checklist = join(directory, 'checklist.md'); await writeFile(checklist, '```json\n' + JSON.stringify({ schemaVersion: 1, releaseVersion: '0.1.0', reviewer: 'Human', orcaAppVersion: 'Recorded', orcaBuild: 'Recorded', orcaCliVersion: 'Recorded', armMacOS: 'Recorded', intelMacOS: 'Recorded', nodeVersion: '24', npmVersion: '11.9.0', sourceRevision: 'a'.repeat(40), cases: ids.map(id => ({ id, status: status === 'PASS-without-evidence' ? 'PASS' : status, evidence: '' })) }) + '\n```');
    const result = spawnSync(process.execPath, [resolve('scripts/check-release-gates.mjs'), '--checklist', checklist, '--version', '0.1.0'], { encoding: 'utf8' }); expect(result.status).toBe(1); expect(JSON.parse(result.stdout)).toMatchObject({ ok: false, error: { code: 'HUMAN_RELEASE_GATE_BLOCKED' } });
  } finally { await rm(directory, { recursive: true, force: true }); }
});

it('rejects a fabricated all-PASS receipt for a different release source under GITHUB_SHA', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'designcanvas-human-gate-'));
  try {
    const checklist = join(directory, 'checklist.md');
    await writeFile(checklist, '```json\n' + JSON.stringify({ schemaVersion: 1, releaseVersion: '0.1.0', reviewer: 'Human', orcaAppVersion: 'Recorded', orcaBuild: 'Recorded', orcaCliVersion: 'Recorded', armMacOS: 'Recorded', intelMacOS: 'Recorded', nodeVersion: '24', npmVersion: '11.9.0', sourceRevision: 'a'.repeat(40), cases: ids.map(id => ({ id, status: 'PASS', evidence: 'Immutable human evidence record' })) }) + '\n```');
    const result = spawnSync(process.execPath, [resolve('scripts/check-release-gates.mjs'), '--checklist', checklist, '--version', '0.1.0'], { encoding: 'utf8', env: { ...process.env, GITHUB_SHA: 'b'.repeat(40) } });
    expect(result.status, result.stdout).toBe(1);
    expect(JSON.parse(result.stdout)).toMatchObject({ ok: false, error: { code: 'HUMAN_RELEASE_GATE_BLOCKED' } });
  } finally { await rm(directory, { recursive: true, force: true }); }
});

async function verifyReceipt(source: string, options: { pin?: string; revision?: string; version?: string; sha?: string; extraArgs?: string[]; checkout?: string } = {}) {
  const directory = await mkdtemp(join(tmpdir(), 'designcanvas-human-gate-'));
  try {
    const receipt = join(directory, 'receipt.json'); await writeFile(receipt, source);
    const args = ['--receipt', receipt, '--receipt-sha256', options.pin ?? createHash('sha256').update(source).digest('hex'), '--version', options.version ?? '0.1.0', '--source-revision', options.revision ?? releaseRevision, '--tarball-sha256', options.sha ?? releaseTarballSha, '--skill-zip-sha256', releaseSkillZipSha, '--bundle-digest', releaseBundleDigest, '--runtime-digest', releaseRuntimeDigest, ...(options.extraArgs ?? [])];
    return spawnSync(process.execPath, [resolve(options.checkout ?? '.', 'scripts/check-release-gates.mjs'), ...args], { cwd: options.checkout, encoding: 'utf8', env: { ...process.env, GITHUB_SHA: releaseRevision, RELEASE_SOURCE_REVISION: releaseRevision, RELEASE_VERSION: '0.1.0', RELEASE_SHA256: releaseTarballSha } });
  } finally { await rm(directory, { recursive: true, force: true }); }
}

it('accepts only a content-pinned independent human receipt bound to the exact audited release', async () => {
  const source = JSON.stringify(humanReceipt()); const result = await verifyReceipt(source);
  expect(result.status, result.stdout).toBe(0);
  expect(JSON.parse(result.stdout)).toMatchObject({ ok: true, releaseVersion: '0.1.0', sourceRevision: releaseRevision, tarballSha256: releaseTarballSha, receiptSha256: createHash('sha256').update(source).digest('hex') });
});

it('validates an exact-release receipt from checkout runtime inputs without any docs or ignored files', async () => {
  const checkout = await mkdtemp(join(tmpdir(), 'designcanvas-docs-free-checkout-'));
  try {
    for (const path of ['scripts/check-release-gates.mjs', 'packages/cli/package.json']) {
      const destination = join(checkout, path);
      await mkdir(dirname(destination), { recursive: true });
      await copyFile(resolve(path), destination);
    }
    await expect(stat(join(checkout, 'docs'))).rejects.toMatchObject({ code: 'ENOENT' });
    const result = await verifyReceipt(JSON.stringify(humanReceipt()), { checkout });
    expect(result.status, result.stdout + result.stderr).toBe(0);
    expect(JSON.parse(result.stdout)).toMatchObject({ ok: true, releaseVersion: '0.1.0', sourceRevision: releaseRevision, cases: ids });
  } finally { await rm(checkout, { recursive: true, force: true }); }
});

it.each(['releaseVersion', 'sourceRevision', 'tarballSha256', 'receiptSource', 'recordedAt'] as const)('rejects a missing or mismatched %s', async field => {
  const receipt: Record<string, unknown> = humanReceipt(); delete receipt[field];
  const missing = await verifyReceipt(JSON.stringify(receipt)); expect(missing.status, missing.stdout).toBe(1);
  receipt[field] = field === 'sourceRevision' ? 'a'.repeat(40) : field === 'tarballSha256' ? 'd'.repeat(64) : field === 'releaseVersion' ? '0.3.0' : 'Untrusted';
  const mismatch = await verifyReceipt(JSON.stringify(receipt)); expect(mismatch.status, mismatch.stdout).toBe(1);
});
it.each([
  { pin: '0'.repeat(64) }, { revision: 'a'.repeat(40) }, { version: '0.3.0' }, { sha: 'd'.repeat(64) }, { extraArgs: ['--version', '0.1.0'] },
])('rejects a drifted content pin, conflicting release input or duplicate option: %j', async options => {
  const result = await verifyReceipt(JSON.stringify(humanReceipt()), options);
  expect(result.status, result.stdout).toBe(1); expect(JSON.parse(result.stdout)).toMatchObject({ ok: false, error: { code: 'HUMAN_RELEASE_GATE_BLOCKED' } });
});
it.each(['duplicate-root', 'escaped-duplicate', 'duplicate-case-key', 'extra-root', 'extra-case', 'duplicate-case', 'oversized', 'deep'] as const)('rejects ambiguous or unbounded external receipt input: %s', async kind => {
  const receipt = humanReceipt(); let source = JSON.stringify(receipt);
  if (kind === 'duplicate-root') source = source.replace('{', '{"sourceRevision":"' + releaseRevision + '",');
  if (kind === 'escaped-duplicate') source = source.replace('{', '{"source\\u0052evision":"' + releaseRevision + '",');
  if (kind === 'duplicate-case-key') source = source.replace('"status":"PASS"', '"status":"PASS","status":"PASS"');
  if (kind === 'extra-root') source = JSON.stringify({ ...receipt, approval: true });
  if (kind === 'extra-case') source = source.replace('"status":"PASS"', '"status":"PASS","approval":true');
  if (kind === 'duplicate-case') { receipt.cases[1] = receipt.cases[0]!; source = JSON.stringify(receipt); }
  if (kind === 'oversized') source += ' '.repeat(70_000);
  if (kind === 'deep') source = '{"extra":' + '['.repeat(30) + '0' + ']'.repeat(30) + '}';
  const result = await verifyReceipt(source); expect(result.status, result.stdout).toBe(1);
});
it.each(['UNRUN', 'BLOCKED', 'FAIL', 'empty-evidence', 'empty-reviewer'])('rejects an independently pinned receipt with incomplete human observations: %s', async kind => {
  const receipt = humanReceipt();
  if (kind === 'empty-reviewer') receipt.reviewer = '';
  else if (kind === 'empty-evidence') receipt.cases[0]!.evidence = '';
  else receipt.cases[0]!.status = kind;
  const result = await verifyReceipt(JSON.stringify(receipt)); expect(result.status, result.stdout).toBe(1);
});

it.each(['minimum-macos', 'claude-design-skill'])('rejects a pinned receipt missing the mandatory %s case', async id => {
  const receipt = humanReceipt(); receipt.cases = receipt.cases.filter(item => item.id !== id);
  const result = await verifyReceipt(JSON.stringify(receipt)); expect(result.status, result.stdout).toBe(1);
});

it.each(['minimumMacOS', 'claudeCodeVersion'])('rejects a pinned receipt missing required %s metadata', async field => {
  const receipt: Record<string, unknown> = humanReceipt(); delete receipt[field];
  const result = await verifyReceipt(JSON.stringify(receipt)); expect(result.status, result.stdout).toBe(1);
});

it.each(['15.4', '13.7', '14', '14.x', '14.0.0.1', '14.' + '1'.repeat(64)])('rejects a minimum macOS observation outside the advertised 14.x floor: %s', async minimumMacOS => {
  const result = await verifyReceipt(JSON.stringify({ ...humanReceipt(), minimumMacOS })); expect(result.status, result.stdout).toBe(1);
});
it.each(['UNAVAILABLE', 'UNRUN', '', '2.1.14' + 'x'.repeat(128)])('rejects placeholder or unbounded Claude acceptance metadata: %s', async claudeCodeVersion => {
  const result = await verifyReceipt(JSON.stringify({ ...humanReceipt(), claudeCodeVersion })); expect(result.status, result.stdout).toBe(1);
});
it.each(['minimum-macos', 'claude-design-skill'])('blocks an UNRUN %s gate even in a correctly pinned fixture receipt', async id => {
  const receipt = humanReceipt(); receipt.cases.find(item => item.id === id)!.status = 'UNRUN';
  const result = await verifyReceipt(JSON.stringify(receipt)); expect(result.status, result.stdout).toBe(1);
});

it.each(['skillZipSha256', 'bundleDigest', 'runtimeDigest', 'buildKind'] as const)('requires exact release Skill identity: %s', async field => {
  const receipt: Record<string, unknown> = humanReceipt(); delete receipt[field];
  expect((await verifyReceipt(JSON.stringify(receipt))).status).toBe(1);
  receipt[field] = field === 'buildKind' ? 'development' : '0'.repeat(64);
  expect((await verifyReceipt(JSON.stringify(receipt))).status).toBe(1);
});
it.each(Object.entries(coldStartEvidence).flatMap(([id, fields]) => fields.map(field => [id, field])))('requires standalone observation %s/%s within the original 14 cases', async (id, field) => {
  const receipt = humanReceipt(); const item = receipt.cases.find(item => item.id === id)!;
  delete item.observations![field!]; expect((await verifyReceipt(JSON.stringify(receipt))).status).toBe(1);
  item.observations![field!] = 'UNRUN'; expect((await verifyReceipt(JSON.stringify(receipt))).status).toBe(1);
});
