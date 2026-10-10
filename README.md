# DesignCanvas — pre-release macOS Alpha

DesignCanvas is a local-first DOM/CSS design workspace for Codex. `/design` is the primary workflow: inspect the application, agree on a structured brief, explicitly confirm that exact revision, then create or revise artboards in Studio inside the current conversation's in-app browser.

The Alpha is not published by this repository's implementation work. Real Codex IAB validation and physical Intel testing remain blocking, unrun human gates in [the release checklist](docs/release/iab-alpha-checklist.md). Automated browser tests and a universal binary are not substitutes.

## Requirements and local setup

macOS 14 or later on Apple Silicon or Intel; Node.js ≥22.12. Release jobs use Node 24 and npm ≥11.5.1 (Trusted Publishing itself requires Node ≥22.14). A compatible Codex app/IAB is required for annotations. Installed tarballs include the CLI, Studio, managed skill and ad-hoc-signed universal WKWebView exporter; Xcode/Swift are development requirements, not installed-package dependencies. The package is ad-hoc signed, not Developer ID signed or notarized.

Build and verify a local tarball with the development commands below, then install it from its absolute `.tgz` path. Only `designcanvas-cli` is public; all `@designcanvas/*` workspaces are private and bundled.

```sh
npm install /absolute/path/designcanvas-cli-0.1.0.tgz
designcanvas-cli init --project /absolute/path/application --json
designcanvas-cli doctor --project /absolute/path/application --json
```

`init` installs the managed `/design` skill under `.agents/skills/designcanvas/`, preserves `AGENTS.md`, and excludes canonical data from Git. `skill install`, `skill upgrade` and `skill unlink` preserve ownership boundaries; `skill link` is explicitly for an external development test project. See the installed `references/cli-contract.md` for strict payloads.

## Design workflow and CLI

Use `/design` for design requests, not ordinary coding. Choose how each missing asset is obtained: network search, ImageGen, or an explicitly labeled placeholder. Nothing fetches/generates a missing asset before that choice. No initial artboard is generated before exact brief confirmation. Draft/unsent annotations cause no action; IAB owns annotation bodies and lifecycle. Sent edits are revision-checked CLI transactions. Application source is unchanged unless the user explicitly requests implementation/application of a named task or snapshot.

Every command supports `--project`, `--input <file|->` and `--json`. JSON input contains `schemaVersion: 1`; stdout is one success/error envelope, diagnostics go to stderr. Stable commands include `init`, `task`, `brief`, `variant`, `artboard`, `context`, `snapshot`, `transaction apply`, `open`, `status`, `stop`, `doctor`, `export png`, `export pdf` and `skill`. `doctor` is read-only: `skip` is not a passed check, newer schemas are read-only, and paths/tokens/design contents/hashes are redacted. Canonical reads have no fixed 32 MiB product limit; they use bounded file reads and the process's available diagnostic memory. If Node's memory/string resources are insufficient, `canonical-schema` reports `skip`, `CANONICAL_CHECK_LIMIT`, `readOnly:true`: diagnosis is incomplete, not corrupt or proven valid. Retry with more Node memory. `healthy:true` means no check reported `fail`, not that skipped checks passed.

```sh
printf '%s\n' '{"schemaVersion":1,"name":"Checkout"}' | designcanvas-cli task create --json --input -
printf '%s\n' '{"schemaVersion":1,"taskId":"UUID"}' | designcanvas-cli open --json --input -
designcanvas-cli stop --json
```

`open` returns a short-lived, one-time localhost URL; open it in the current Codex conversation's IAB. It never launches an external browser. Treat that URL as a credential and do not log/share it.

Binary assets are imported through `transaction apply`, not direct filesystem writes or a separate command. The operation is `asset.import` with `encoding:"base64"`, declared `mediaType` and a canonical padded base64 string or flat array of independent chunks. Static PNG/JPEG/GIF/WebP and local WOFF/WOFF2 fonts are validated by actual bytes; SVG/HTML/remote/executable formats and paths are rejected. Use `data.importedAssets[].object` in artboard image/CSS/font URLs `/assets/<object>`. `asset.release` removes ownership, but current artboard and retained snapshot references continue to retain and count bytes. Imports are deduplicated by content; base revisions prevent lost writes.

The quota is exactly 500,000,000 unique reachable binary bytes per task, with no smaller per-file/online quota. To avoid unbounded allocation, encoded chunks are bounded at 32 MiB each, nesting at 128, and one transaction transport at `ceil(500,000,000/3)*4 + 32 MiB`; large assets must use multiple chunks. Chunks stream through private same-volume staging and the manifest rename is the only commit point. The decoded input bound for a single transaction is 500,000,000 bytes; import repeated large assets in separate transactions. GC retains current ownership and snapshots and removes only proven orphan objects/staging. Artboards are limited to 30, with a warning at 1,000 layers and a hard 3,000-layer limit; 20 unpinned automatic snapshots are kept, named manual snapshots remain, and task trash retains 30 days.

## Local storage, security and exports

Canonical task data lives only in `.designcanvas/`. HTML projections are derived, never another writable source. Files/directories are owned/private; transaction locking, compare-and-swap, fsync and atomic manifest replacement provide conflict/crash recovery. Runtime credentials/logs live in the private per-project cache under `~/Library/Caches/DesignCanvas/runtime/`, not canonical design data. Logs exclude design payloads and credentials.

The service binds only `127.0.0.1` on a random port. CLI bearer authentication, task-bound browser sessions, one-time open tokens, exact Host/Origin and CSRF checks enforce local boundaries; no cloud design backend, remote MCP, WebMCP or Plugin Extension is required. Passive projections have JavaScript disabled and external resources blocked. Same-account malicious processes are outside the token isolation threat model.

PNG supports 1×/2×/3×. PDF uses 2× raster pages with each artboard's logical page size; it is not vector text. Export responses capture task/artboard revisions and report per-artboard errors while retaining successes. Export destinations must be outside canonical storage; existing files are never silently overwritten. Font availability and WKWebView rendering can vary with the system.

## Development and release verification

On macOS with Xcode/Swift, Node 24 and npm ≥11.5.1:

```sh
npm ci
npm run build:native
npm run test:native
npm run typecheck
npm test
npm run e2e
npm run check:licenses
npm run build
npm pack --workspace packages/cli --dry-run
npm run verify:pack
```

Install Playwright Chromium first when absent (`npx playwright install chromium`). `npm test` includes real security/atomicity/recovery/parity/pack gates and real adapter load/serialize measurements at 300/1,000/3,000 layers, with no machine-fragile timing thresholds. Artifact assembly is sequential; do not run shared build/dist writes concurrently. `DESIGNCANVAS_TEST_PREBUILT=1` verifies existing artifacts instead of rebuilding them for a release; `DESIGNCANVAS_PACK_TARBALL=/absolute/path/file.tgz` or `verify:pack -- --tarball <path>` audits/smokes that exact tarball. Smoke installs it offline in a clean temporary project, tests init/status/doctor/skill/open/PNG export/stop, refuses source-tree fallbacks, and cleans up.

`DESIGNCANVAS_DEV_ASSETS=1` explicitly permits source-worktree lookup when packaged assets are unavailable; it is never set during release smoke. Universal assembly builds both macOS 14 slices, joins them and ad-hoc signs/verifies the final helper. License scanning is offline/deterministic over lockfile-verified installed runtime workspaces, transitive dependencies and actual bundle contributors; missing/unknown/GPL-incompatible licenses fail closed. Runtime license notices are packaged under `dist/licenses/`. The report distinguishes conservative compatibility-only dependencies from redistributed bundle contents. Where upstream npm archives omit standalone licenses, [THIRD_PARTY_NOTICES](THIRD_PARTY_NOTICES) preserves exact source copyright lines and standard permission text as distributor-compiled notices, with pinned package/version/source/notice hashes; missing or drifting evidence fails the gate.

CI checks Node 22.12 and 24 on macOS, including native tests/universal/signature verification. `v*` release tags build once, create one audited tarball and pass the same SHA-verified artifact to an OIDC/provenance-only npm publish job on default `latest`, with no additional Alpha dist-tag. Release requires independent, content-pinned human evidence for the [real-IAB/physical-Intel checklist](docs/release/iab-alpha-checklist.md), exactly bound to that package version, source revision and tarball SHA. The `alpha-release` protected environment provides the receipt and SHA pin; the checked-in UNRUN checklist is only a template. Configure the npm Trusted Publisher and required reviewers before releasing. Local tests do not validate remote CI/OIDC, real IAB or physical Intel gates, and create no release tag or publish. GPL-3.0-only; see [LICENSE](LICENSE).
