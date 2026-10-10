export const humanCaseIds = ['brief-confirmation', 'current-conversation-iab', 'annotation-element', 'annotation-region', 'annotation-artboard', 'no-action-before-send', 'sent-cli-mutation', 'sse-refresh', 'png-and-mixed-pdf', 'restart-reopen', 'application-source-unchanged', 'physical-intel'];
export const releaseRevision = 'b'.repeat(40);
export const releaseTarballSha = 'c'.repeat(64);
export function humanReceipt() {
  return { schemaVersion: 2, releaseVersion: '0.1.0', sourceRevision: releaseRevision, tarballSha256: releaseTarballSha, receiptSource: { kind: 'human-release-review', recordId: 'private-review/fixture-1' }, recordedAt: '2026-10-10T06:00:00.000Z', reviewer: 'Fixture human', codexAppVersion: 'Fixture recorded', codexBuild: 'Fixture recorded', iabVersion: 'Fixture recorded', armMacOS: 'Fixture recorded', intelMacOS: 'Fixture recorded', nodeVersion: '24.14.0', npmVersion: '11.9.0', cases: humanCaseIds.map(id => ({ id, status: 'PASS', evidence: 'private-review/fixture-1/' + id })) };
}
