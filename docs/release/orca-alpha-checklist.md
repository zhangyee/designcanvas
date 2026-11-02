# Alpha release — blocking human checklist

Current status: UNRUN. Automated Chromium E2E, a local metadata shim, fake Orca command fixtures and Rosetta do not validate the real Orca browser or a physical Intel Mac. No item below is pre-approved. A mismatch blocks release; record the actual behavior and obtain an evidence-backed scope/architecture decision.

Use an isolated application fixture and the audited tarball. Keep real projects, design text, tokens, localhost URLs, annotation bodies and canonical files out of public CI artifacts. Record evidence references to redacted screenshots/recordings or review notes, not credentials or copied annotations.

## Procedure

1. Download the immutable build-audit artifact for the intended tag/run. Record its exact source revision, package release version and tarball SHA-256, together with Orca app/build/CLI versions, agent identity, macOS and Node/npm. Record an actual 14.x `minimumMacOS` observation and the authenticated `claudeCodeVersion` (version number only), each with independent immutable case evidence. Test that same tarball on Apple Silicon and separately on physical Intel hardware. Retain the private review evidence under an immutable record ID.
2. In Orca, invoke `/design` on the fixture with an authenticated Claude Code session; record `claude-design-skill` acceptance. Record Codex observations independently. An unavailable Claude login blocks future Alpha, not ongoing development. Inspect context, resolve each missing asset through the user's chosen search/ImageGen/labeled-placeholder option, persist and display the exact structured brief. Confirm that no artboard is generated until that exact brief revision is explicitly confirmed.
3. Use CLI `open --task <taskId> --json`; verify automatic opening in the correct local Orca worktree with no one-time URL/token in stdout, stderr or logs. Verify Studio/artboard metadata and task isolation.
4. Create separate Studio element, region and artboard comments. Verify private plain-text sidecar persistence and independent revisions, and no canonical task revision change, automatic agent edit or application-source write from saving comments. Read `comments list --task <taskId> --json` and `view --task <taskId> --json`; bodies must be absent from all other output, logs, snapshots and exports. Orca owns real application-page annotations; unifying its native UI with Studio comments is a separate deferred task.
5. Send a requested edit to the agent. Verify the selected task/artboard/node metadata is resolved against current revisions, CLI transaction mutation commits, and SSE refresh reflects it. Repeat with a stale target; no silent retarget/force is allowed.
6. Export PNG at 1×/2×/3× and one mixed-size PDF; verify pixel dimensions, page sizes, fonts and local imported images. Confirm partial failures preserve successful outputs and return results.
7. Stop/restart the service and reopen. Verify canonical design recovery, a new one-time token/session, regenerated projections and preserved private Studio comments without importing Orca application annotations.
8. Compare the fixture application's source to its baseline: zero writes without an explicit implementation request naming a task/snapshot. Test explicit implementation separately if desired; it is not authorization for earlier design actions.
9. Repeat the installed-package smoke/export and relevant Orca steps on a physical Intel Mac running macOS 14+. Cross-compilation, an Intel CI VM or Rosetta is insufficient for this item.

Minimum macOS 14, physical Intel, authenticated Claude `/design` and exact-artifact Orca gates remain UNRUN until separately observed. The strict receipt requires all 14 cases; `minimumMacOS` must be an actual 14.x version, and `claudeCodeVersion` a bounded version number. Missing/UNRUN cases or placeholder metadata block release. Record Codex and Claude provider results independently; an unavailable Claude login is not a PASS. Windows/Linux smoke is also UNRUN and blocks any new platform claim, not the current macOS-only scope. Do not add OS adapters as release cleanup. Validate the built-in filesystem/ACL and process-identity bridges on each claimed platform.

## UNRUN receipt template — not a publish credential

Keep this repository template UNRUN. After observing every case, a human tester creates a separate UTF-8 JSON file conforming to [human-receipt.schema.json](human-receipt.schema.json), with an ISO timestamp, private review record ID and exact source/version/tarball identity. No completed receipt is committed to the release source: doing so would change the source revision and require another audited artifact. Missing/skipped evidence, duplicate JSON keys/cases, unknown fields and mismatched identity fail closed. Receipt input is bounded to 64 KiB and 16 levels as control-plane evidence, independently of product design/asset quotas.

```json
{
  "schemaVersion": 2,
  "releaseVersion": "0.2.0",
  "sourceRevision": "",
  "tarballSha256": "",
  "receiptSource": { "kind": "human-release-review", "recordId": "" },
  "recordedAt": "",
  "reviewer": "",
  "orcaAppVersion": "",
  "orcaBuild": "",
  "orcaCliVersion": "",
  "armMacOS": "",
  "intelMacOS": "",
  "minimumMacOS": "",
  "claudeCodeVersion": "",
  "nodeVersion": "",
  "npmVersion": "",
  "cases": [
    { "id": "brief-confirmation", "status": "UNRUN", "evidence": "" },
    { "id": "orca-studio-host", "status": "UNRUN", "evidence": "" },
    { "id": "comment-element", "status": "UNRUN", "evidence": "" },
    { "id": "comment-region", "status": "UNRUN", "evidence": "" },
    { "id": "comment-artboard", "status": "UNRUN", "evidence": "" },
    { "id": "comment-private-sidecar", "status": "UNRUN", "evidence": "" },
    { "id": "revision-checked-cli-mutation", "status": "UNRUN", "evidence": "" },
    { "id": "sse-refresh", "status": "UNRUN", "evidence": "" },
    { "id": "png-and-mixed-pdf", "status": "UNRUN", "evidence": "" },
    { "id": "restart-reopen", "status": "UNRUN", "evidence": "" },
    { "id": "application-source-unchanged", "status": "UNRUN", "evidence": "" },
    { "id": "physical-intel", "status": "UNRUN", "evidence": "" },
    { "id": "minimum-macos", "status": "UNRUN", "evidence": "" },
    { "id": "claude-design-skill", "status": "UNRUN", "evidence": "" }
  ]
}
```

## Publisher setup

Before any release, configure the npm package's Trusted Publisher to this repository, `release.yml`, and the `alpha-release` GitHub environment. Configure that environment with required human reviewers and tag-only deployment rules. The reviewer must download the workflow's audited tarball, compare its reported SHA-256, perform the real-Orca/physical-Intel checks and privately retain evidence before approval. Never approve based only on automated green checks.

Store the independent receipt's **exact file contents** as the environment-only configuration variable `DESIGNCANVAS_ALPHA_RECEIPT_JSON`, and its SHA-256 as `DESIGNCANVAS_ALPHA_RECEIPT_SHA256`. Do not define either name at repository/organization scope; reviewers must verify the values' protected-environment origin and the private immutable `receiptSource.recordId`. Respect GitHub's per-variable limit as well as the validator's limit. Hash the original file bytes (including any final newline), not a reformatted JSON representation. Retain that file and pin in the review record before approving this run. No npm token belongs in either value.

For an offline validation against known audited inputs:

```sh
npm run verify:release-human -- --receipt /private/review/receipt.json --receipt-sha256 <receipt-sha256> --version <package-version> --source-revision <audited-source-revision> --tarball-sha256 <audited-tarball-sha256>
```

The publish job snapshots the environment receipt into a private read-only file, checks its content pin and strict schema, and exact-matches source revision/version/tarball SHA against the build-audit outputs, audit report and current `GITHUB_SHA`. Conflicting inputs and absent pins block publication. It uploads the validated receipt and binding result as a separate immutable Actions artifact before publish. The repository UNRUN template is never read as release authorization; without independent evidence, `npm run verify:release-human` remains blocked. Keep evidence references redacted: no design text, tokens, localhost URLs or copied annotation bodies in the uploaded receipt.

Publishing uses Node 24, npm ≥11.5.1, short-lived GitHub OIDC credentials and provenance, on npm's default `latest` dist-tag even for Alpha (no additional Alpha tag). No npm publish token is configured. Build and audit create one tarball; the publish job downloads and SHA-verifies that identical artifact without rebuilding/repacking. Remote CI/OIDC and real human/hardware execution are not verified by local workflow-script tests. See [npm Trusted Publishing](https://docs.npmjs.com/trusted-publishers/), [GitHub's npm provenance guide](https://docs.github.com/en/actions/tutorials/publish-packages/publish-nodejs-packages) and [GitHub configuration variables](https://docs.github.com/en/actions/reference/workflows-and-actions/variables).
