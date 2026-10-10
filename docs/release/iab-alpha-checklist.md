# Alpha release — blocking human checklist

Current status: UNRUN. Automated Chromium E2E, a local metadata shim, universal slice checks and Rosetta do not validate the real Codex IAB or a physical Intel Mac. No item below is pre-approved. A mismatch blocks release; record the actual behavior and obtain an evidence-backed scope/architecture decision.

Use an isolated application fixture and the audited tarball. Keep real projects, design text, tokens, localhost URLs, annotation bodies and canonical files out of public CI artifacts. Record evidence references to redacted screenshots/recordings or review notes, not credentials or copied annotations.

## Procedure

1. Record the Codex app version/build, IAB/browser build, macOS, Node/npm, source revision and release version in the receipt below. Test on Apple Silicon and separately on physical Intel hardware. Record the audited tarball SHA-256 in the private review evidence; the protected environment reviewer must compare the workflow's exact artifact identity.
2. In Codex, invoke `/design` on the fixture. Inspect context, resolve each missing asset through the user's chosen search/ImageGen/labeled-placeholder option, persist and display the exact structured brief. Confirm that no artboard is generated until that exact brief revision is explicitly confirmed.
3. Use CLI `open` and open the one-time URL in the current conversation's IAB. Do not launch Safari/Chrome. Verify Studio/artboard metadata and task isolation.
4. Create separate element, region and artboard annotations. Before Send, verify no CLI mutation, task revision change, annotation-body persistence or application-source write. Drafts, dismissal, cancellation and reopen must remain IAB-owned.
5. Send a requested edit. Verify the selected task/artboard/node metadata is resolved against current revisions, CLI transaction mutation commits, and SSE refresh reflects it. Repeat with a stale target; no silent retarget/force is allowed.
6. Export PNG at 1×/2×/3× and one mixed-size PDF; verify pixel dimensions, page sizes, fonts and local imported images. Confirm partial failures preserve successful outputs and return results.
7. Stop/restart the service and reopen. Verify canonical design recovery, a new one-time token/session, regenerated projections and no annotation lifecycle assumed by DesignCanvas.
8. Compare the fixture application's source to its baseline: zero writes without an explicit implementation request naming a task/snapshot. Test explicit implementation separately if desired; it is not authorization for earlier design actions.
9. Repeat the installed-package smoke/export and relevant IAB steps on a physical Intel Mac running macOS 14+. Cross-compilation, an Intel CI VM or Rosetta is insufficient for this item.

## Recorded receipt

Only a human tester may replace UNRUN/BLOCKED/FAIL with PASS after observing the corresponding behavior. Fill every version/environment/evidence field; missing or skipped fields block `npm run verify:release-human`. The JSON is machine-validated; prose must retain any unresolved issue.

```json
{
  "schemaVersion": 1,
  "releaseVersion": "0.1.0",
  "reviewer": "",
  "codexAppVersion": "",
  "codexBuild": "",
  "iabVersion": "",
  "armMacOS": "",
  "intelMacOS": "",
  "nodeVersion": "",
  "npmVersion": "",
  "sourceRevision": "",
  "cases": [
    { "id": "brief-confirmation", "status": "UNRUN", "evidence": "" },
    { "id": "current-conversation-iab", "status": "UNRUN", "evidence": "" },
    { "id": "annotation-element", "status": "UNRUN", "evidence": "" },
    { "id": "annotation-region", "status": "UNRUN", "evidence": "" },
    { "id": "annotation-artboard", "status": "UNRUN", "evidence": "" },
    { "id": "no-action-before-send", "status": "UNRUN", "evidence": "" },
    { "id": "sent-cli-mutation", "status": "UNRUN", "evidence": "" },
    { "id": "sse-refresh", "status": "UNRUN", "evidence": "" },
    { "id": "png-and-mixed-pdf", "status": "UNRUN", "evidence": "" },
    { "id": "restart-reopen", "status": "UNRUN", "evidence": "" },
    { "id": "application-source-unchanged", "status": "UNRUN", "evidence": "" },
    { "id": "physical-intel", "status": "UNRUN", "evidence": "" }
  ]
}
```

## Publisher setup

Before any release, configure the npm package's Trusted Publisher to this repository, `release.yml`, and the `alpha-release` GitHub environment. Configure that environment with required human reviewers and tag-only deployment rules. The reviewer must download the workflow's audited tarball, compare its reported SHA-256, inspect this completed receipt and privately retain real-IAB/Intel evidence before approval. Never approve based only on automated green checks. The checked-in UNRUN receipt currently blocks publication even if an environment were accidentally left unprotected.

Publishing uses Node 24, npm ≥11.5.1, short-lived GitHub OIDC credentials and provenance. No npm publish token is configured. Build and audit create one tarball; the publish job downloads and SHA-verifies that identical artifact without rebuilding/repacking. See [npm Trusted Publishing](https://docs.npmjs.com/trusted-publishers/) and [GitHub's npm provenance guide](https://docs.github.com/en/actions/tutorials/publish-packages/publish-nodejs-packages).
