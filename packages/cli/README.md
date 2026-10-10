# DesignCanvas CLI — pre-release Alpha

Local-first DOM/CSS design tasks for Codex. Requires macOS 14+, Node.js 22.12+ and a Codex installation with the in-app browser. This repository has not published or validated a production Alpha release.

The package contains the CLI, Studio, managed `/design` skill, dependency license notices and an ad-hoc-signed arm64+x86_64 WKWebView exporter. No build tools or source-worktree assets are required by the installed tarball.

For a locally built tarball: `npm install /absolute/path/designcanvas-cli-0.1.0.tgz`. In an application project, run `designcanvas-cli init --json`, `designcanvas-cli skill install --json`, then use `/design` in Codex. Inspect `designcanvas-cli doctor --json`; skipped server checks mean offline, not passed. A `canonical-schema` check with `CANONICAL_CHECK_LIMIT`, `skip` and `readOnly:true` means diagnostic memory is insufficient; retry with more Node memory. It is not a corruption verdict or proof of validity. `healthy:true` only means no check failed. `open --json --input -` accepts `{ "schemaVersion": 1, "taskId": "UUID" }` and returns a one-time IAB URL without launching an external browser.

Canonical data stays in the project's `.designcanvas/`; all writes use revision-checked CLI transactions. The loopback server uses task-bound sessions, one-time tokens, exact Origin checks and CSRF protection. DesignCanvas never stores IAB annotation bodies or changes application source without an explicit implementation request.

PNG exports support 1×/2×/3×; mixed-size PDF pages use 2× rasterization. Only passive local raster images and WOFF/WOFF2 fonts are imported through `transaction apply`. The task's asset quota is exactly 500,000,000 unique reachable bytes. Large imports use flat base64 chunks (at most 32 MiB encoded per chunk), not a per-asset size quota.

Real Codex IAB and physical Intel validation remain blocking human release gates; a universal binary or automated browser test does not prove either. See the source repository's `docs/release/iab-alpha-checklist.md`. GPL-3.0-only; bundled dependency notices are in `dist/licenses/`.
