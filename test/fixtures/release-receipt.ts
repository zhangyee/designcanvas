export const humanCaseIds = ['brief-confirmation', 'orca-studio-host', 'comment-element', 'comment-region', 'comment-artboard', 'comment-private-sidecar', 'revision-checked-cli-mutation', 'sse-refresh', 'png-and-mixed-pdf', 'restart-reopen', 'application-source-unchanged', 'physical-intel', 'minimum-macos', 'claude-design-skill'];
export const releaseRevision = 'b'.repeat(40);
export const releaseTarballSha = 'c'.repeat(64);
export function humanReceipt() {
  return { schemaVersion: 2, releaseVersion: '0.2.0', sourceRevision: releaseRevision, tarballSha256: releaseTarballSha, receiptSource: { kind: 'human-release-review', recordId: 'private-review/fixture-1' }, recordedAt: '2026-10-10T06:00:00.000Z', reviewer: 'Fixture human', orcaAppVersion: 'Fixture recorded', orcaBuild: 'Fixture recorded', orcaCliVersion: 'Fixture recorded', armMacOS: 'Fixture recorded', intelMacOS: 'Fixture recorded', minimumMacOS: '14.7.6', claudeCodeVersion: '2.1.14', nodeVersion: '24.14.0', npmVersion: '11.9.0', cases: humanCaseIds.map(id => ({ id, status: 'PASS', evidence: 'private-review/fixture-1/' + id })) };
}
