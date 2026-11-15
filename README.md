# DesignCanvas — pre-release macOS Alpha

DesignCanvas is a local-first DOM/CSS design workspace hosted in Orca. `design` is the agent Skill: agree on a structured brief in conversation, explicitly confirm that exact revision, then generate and verify artboards before opening Studio in the Orca workspace browser.

The Alpha is not published by this repository's implementation work. Exact-artifact real Orca validation, macOS 14 minimum-version and physical Intel testing remain blocking, unrun human gates. Automated browser tests are not substitutes for those human observations.

## Requirements and local setup

Current supported target: macOS 14 or later on Apple Silicon or Intel; Node.js ≥22.12. Minimum-version and physical Intel release smoke remain UNRUN. Windows and Linux are unproven and unsupported by the current filesystem/process-identity bridges; the package retains `os: darwin` and `cpu: arm64/x64`. Release jobs use Node 24 and npm ≥11.5.1.

A running local Orca application and CLI are required to open Studio, read live state and export. Orca 1.4.232 is the tested capability baseline; the CLI feature-detects `--page`, viewport `--scale`, and base64 `full-screenshot` output rather than trusting a version string. Missing capabilities return `ORCA_UNSUPPORTED_VERSION`. Set `ORCA_CLI_COMMAND` when the CLI is outside PATH. Codex and Claude remain agent choices; Orca is the browser host. Record Codex observations independently; authenticated Claude `/design` acceptance is a required human release gate.

Blank and non-Git directories are supported. From-scratch design needs no source files, Git repository, or Node package. To open Studio, the target must be within an existing local Orca workspace (folder or Git). Open an unmanaged target directory as an Orca folder workspace first.

Installed tarballs bundle the CLI, Studio, managed skill and PDF composer with zero external runtime, optional or peer npm dependencies. There is no compiled exporter, Xcode/Swift, signing step or downloaded browser dependency. Secure publication and ACL checks use the built-in macOS `/usr/bin/osascript` fixed-API filesystem bridge; core process identity uses its existing system bridge.

For source development, run these commands in this checkout:

```sh
npm ci
npm run build
npm run link:skills
cd packages/cli
npm link
```

`npm run link:skills` links the whole canonical `skills/design` directory at `~/.agents/skills/design`. The helper resolves this checkout from its script location and preserves existing entries. A link to the same source is unchanged. Conflicting files, directories, foreign links and broken links cause an error. For an alternate directory, run `npm run link:skills -- --skills-dir /absolute/external/skills` from the repository root and pass that directory to Pi.

Bare `npm link` in `packages/cli` registers this source CLI and its executable in npm's global prefix. From the repository root, `npm link --workspace designcanvas-cli` is equivalent. The named command `npm link designcanvas-cli` links a globally registered package into the current consumer's `node_modules`; the target application does not need that step. See [npm link's package and workspace behavior](https://docs.npmjs.com/cli/v11/commands/npm-link/).

Start Pi from any target project:

```sh
cd /absolute/path/to/target-project
pi --skill ~/.agents/skills/
```

Invoke `/skill:design`. Pi loads the explicitly selected skills directory and follows the `design` directory link. Direct `pi --skill /Users/yee/src/designcanvas/.codex/worktree/designcanvas-mvp` also remains supported through recursive repository-root discovery of exactly one `design` Skill. No native Pi alias is registered. The agent resolves scripts relative to the loaded SKILL.md and automatically runs `node <loaded-skill>/scripts/designcanvas.mjs prepare --project <absolute-target> --json`, then forwards stable CLI commands through that same entry. The target needs no Node package, manual init, project Skill copy/link or global CLI.

A complete copied/installed Skill contains its own verified runtime and can move independently of this checkout. Copy the entire `designcanvas/` directory from an audited distribution or unzip `designcanvas-0.2.0.zip`, then start Pi from the target project with `pi --skill /absolute/path/to/designcanvas` and invoke `/skill:design`. Keep `runtime/`, `scripts/`, `references/`, `bundle.json` and licenses together. Node and Orca remain prerequisites; npm/npx, a global CLI, a source checkout and application npm dependencies are not needed to run that copy. Model-provider access is separate from offline runtime availability. Codex uses its `design` Skill entry; Claude uses `/design`. Real provider discovery/brief confirmation is a separate acceptance gate. Build and audit a frozen CLI tarball with the development commands below, then use `pack:skill` as shown below; the output contains the complete `designcanvas/` directory and versioned ZIP. Only `designcanvas-cli` is public; all `@designcanvas/*` workspaces are private and bundled.

Legacy direct `designcanvas-cli init` remains available from a built checkout or installed CLI package; it explicitly installs a complete project Skill and safe Claude alias and initializes canonical data. `skill install/upgrade/unlink` use a sibling ownership receipt outside the exact bundle. Unknown, customized and external copied trees are preserved. Known unmodified four-file installations can migrate; ambiguous legacy bytes require an explicit user move/separate destination. `skill link` remains an explicit external development-test API and is never required by the loaded workflow.

## Design workflow and CLI

Use `/design` for design requests, not ordinary coding. Choose how each missing asset is obtained: network search, ImageGen, or an explicitly labeled placeholder. Nothing fetches/generates a missing asset before that choice. No initial artboard is generated before exact brief confirmation. Saving a Studio comment does not trigger an agent action. Studio owns canvas comments; Orca owns annotations on real application pages. Unifying those two comment interfaces is a separate deferred task. Sent edits are revision-checked CLI transactions. Application source is unchanged unless the user explicitly requests implementation/application of a named task or snapshot.

Every command supports `--project`, `--input <file|->` and `--json`. JSON input contains `schemaVersion: 1`; stdout is one success/error envelope, diagnostics go to stderr. Stable commands include `init`, `task`, `brief`, `variant`, `artboard`, `context`, `snapshot`, `transaction apply`, `open`, `comments`, `view`, `status`, `stop`, `doctor`, `export png`, `export pdf` and `skill`. `doctor` is read-only for canonical/design data; it may reclaim proven-owned stale export staging and close its matching owned export tab. `skip` is not a passed check, newer schemas are read-only, and paths/tokens/design contents/hashes are redacted. Canonical reads have no fixed 32 MiB product limit; they use bounded file reads and the process's available diagnostic memory. If Node's memory/string resources are insufficient, `canonical-schema` reports `skip`, `CANONICAL_CHECK_LIMIT`, `readOnly:true`: diagnosis is incomplete, not corrupt or proven valid. Retry with more Node memory. `healthy:true` means no check reported `fail`, not that skipped checks passed.

Before each PNG/PDF artboard capture, a passive calibration page checks the requested geometry and scale in the same Orca tab. `CAPTURE_FIDELITY_UNVERIFIED` means Orca could not capture that surface reliably; the affected artboard is not exported. Current Orca oversized captures can repeat pixels despite correct dimensions, so those captures fail explicitly pending a separate Orca repair. Calibration checks capture capability, not arbitrary artboard rendering correctness. Existing export scales and pixel budgets still apply.

```sh
printf '%s\n' '{"schemaVersion":1,"name":"Checkout"}' | designcanvas-cli task create --json --input -
designcanvas-cli open --task UUID --json
designcanvas-cli comments list --task UUID --json
designcanvas-cli view --task UUID --json
designcanvas-cli stop --json
```

`open` uses `orca tab create`, `goto`, and `tab show` in a local Orca workspace (folder or Git). It returns task/port/page/reuse metadata, never a one-time URL. Navigation output is discarded so credentials cannot leak. `stop` closes only recorded matching Studio tabs. Every task-scoped call should name `--task <taskId>`; there is no implicit current-task pointer, and `status` lists open sessions.

Studio comments are plain text, at most 4096 characters, in the private, atomic, locked and independently revisioned `.designcanvas/tasks/<taskId>/comments.json` sidecar. They never enter canonical manifests, snapshots or exports. Bodies appear only on `comments list --json` stdout, never in diagnostics, logs, telemetry or runtime descriptors. Read `view`, comments and current node `context` before applying requested feedback; resolve addressed comments using the current sidecar revision. `context` remains the node-context command.

Binary assets are imported through `transaction apply`, not direct filesystem writes or a separate command. The operation is `asset.import` with `encoding:"base64"`, declared `mediaType` and a canonical padded base64 string or flat array of independent chunks. Static PNG/JPEG/GIF/WebP and local WOFF/WOFF2 fonts are validated by actual bytes; SVG/HTML/remote/executable formats and paths are rejected. Use `data.importedAssets[].object` in artboard image/CSS/font URLs `/assets/<object>`. `asset.release` removes ownership, but current artboard and retained snapshot references continue to retain and count bytes. Imports are deduplicated by content; base revisions prevent lost writes.

The quota is exactly 500,000,000 unique reachable binary bytes per task, with no smaller per-file/online quota. To avoid unbounded allocation, encoded chunks are bounded at 32 MiB each, nesting at 128, and one transaction transport at `ceil(500,000,000/3)*4 + 32 MiB`; large assets must use multiple chunks. Chunks stream through private same-volume staging and the manifest rename is the only commit point. The decoded input bound for a single transaction is 500,000,000 bytes; import repeated large assets in separate transactions. GC retains current ownership and snapshots and removes only proven orphan objects/staging. Artboards are limited to 30, with a warning at 1,000 layers and a hard 3,000-layer limit; 20 unpinned automatic snapshots are kept, named manual snapshots remain, and task trash retains 30 days.

The canvas toolbar provides Text (T), Artboard (A), and Note (N). Text and yellow folded-corner notes are independent canvas objects: place them outside or over boards, double-click/Enter to edit plain text, drag to move, and use the right-edge handle to resize width. Enter inserts a newline; Cmd/Ctrl+Enter or blur saves, Escape cancels. Empty new drafts cancel; existing objects may retain empty text. Properties preview locally and commit once, with explicit conflict handling. Undo/Redo and snapshots retain these objects; board Play and PNG/PDF omit them. Notes are design content, distinct from private Studio comments and derived brief assumptions.

Artboard click uses the active board size or 800×600; a drag sets the rectangle. Creation requires a confirmed brief, an unambiguous selected direction, and fewer than 30 boards. T/A/N shortcuts respect text/input/modal focus and pending work. Space temporarily pans. There is one global Play action; board headers retain Focus and Export.

## Local storage, security and exports

Canonical task data lives only in `.designcanvas/`. HTML projections are derived, never another writable source. Files/directories are owned/private; transaction locking, compare-and-swap, fsync and atomic manifest replacement provide conflict/crash recovery. Runtime credentials/logs live in the private per-project cache under `~/Library/Caches/DesignCanvas/runtime/`, not canonical design data. Logs exclude design payloads and credentials.

The service binds only `127.0.0.1` on a random port. CLI bearer authentication, task-bound browser sessions, one-time open tokens, exact Host/Origin and CSRF checks enforce local boundaries; no cloud design backend, remote MCP, WebMCP or Plugin Extension is required. Passive projections have JavaScript disabled and external resources blocked. Same-account malicious processes are outside the token isolation threat model.

PNG supports 1×/2×/3×. PDF uses 2× raster pages with each artboard's logical page size; it is not vector text. Export responses capture task/artboard revisions and report per-artboard errors while retaining successes. Export destinations must be outside canonical storage; existing files are never silently overwritten. Exports require a running Orca browser tab. Capture waits for document, image and font readiness. PDF pages above 14400 pt scale down proportionally; over-budget captures downscale for PDF and fail for PNG. Fonts and browser rendering can vary with the system. The bundled `pdf-lib` version is pinned at build time and audited with its MIT/Zlib transitive notices.

## Development and release verification

On supported macOS with Node 24 and npm ≥11.5.1:

```sh
npm ci
npm run typecheck
npm run check:licenses
npm run build
artifact_parent="$(mktemp -d /tmp/designcanvas-artifacts.XXXXXX)"
npm pack --workspace packages/cli --dry-run
npm pack --workspace packages/cli --ignore-scripts --json --pack-destination "$artifact_parent"
export DESIGNCANVAS_PACK_TARBALL="$artifact_parent/designcanvas-cli-0.2.0.tgz"
DESIGNCANVAS_TEST_PREBUILT=1 npm test
DESIGNCANVAS_TEST_PREBUILT=1 npm run e2e
npm run verify:pack -- --tarball "$DESIGNCANVAS_PACK_TARBALL"
npm run pack:skill -- --tarball "$DESIGNCANVAS_PACK_TARBALL" --destination "$artifact_parent/skill"
npm run verify:skill -- --directory "$artifact_parent/skill/designcanvas" --zip "$artifact_parent/skill/designcanvas-0.2.0.zip"
```

Builds default to `development`. For a release candidate, commit all intended changes, keep Git clean, and replace the build command with `DESIGNCANVAS_BUILD_KIND=release npm run build`. The build and pack refuse dirty or mismatched release source. `prepare` reports `mode`, `buildKind`, `sourceRevision`, version and both digests; source mode remains `development` even when reading a sealed release build. Digests detect corruption/mixed files, not publisher authenticity. `distribution.json` binds source/version/build kind, CLI tarball SHA, Skill ZIP SHA, bundle digest and runtime digest. Packing requires a new destination under an owned private parent (0700); it publishes one complete directory without replacing existing entries. A failed copy leaves no final destination and can be retried. Unknown interrupted/replaced staging is preserved.

Install Playwright Chromium first when absent (`npx playwright install chromium`). `npm test` includes real security/atomicity/recovery/parity/pack gates and real adapter load/serialize measurements at 300/1,000/3,000 layers, with no machine-fragile timing thresholds. Artifact assembly is sequential; do not run shared build/dist writes concurrently. `DESIGNCANVAS_TEST_PREBUILT=1` verifies existing artifacts instead of rebuilding them for a release; `DESIGNCANVAS_PACK_TARBALL=/absolute/path/file.tgz` or `verify:pack -- --tarball <path>` audits/smokes that exact tarball. Automated smoke uses an explicit fake Orca in its own temporary project; it never drives real user tabs. Smoke installs it offline in a clean temporary project, tests init/status/doctor/skill/open/PNG export/stop, refuses source-tree fallbacks, and cleans up.

For source instruction/reference/workflow edits, Pi `/reload` or the next script invocation uses current finite source templates without a TypeScript rebuild; instruction changes alter the bundle digest without changing execution identity. TypeScript/CLI/server/Studio edits require `npm run build` in the repository. No watcher or implicit rebuild is installed. A mismatched running service is preserved; inspect `status`/`doctor` and explicitly stop/reopen when appropriate. Installed Skill copies stay independent of subsequent source edits.

`DESIGNCANVAS_DEV_ASSETS=1` is an explicit developer-only static-assets override; the complete Skill always validates its required payload and fails closed on missing files. Release and copy-only smoke leave the override unset. The build currently reports the large Studio chunk and deliberate developer `skill link` template URL warnings. These remain visible; no blanket warning suppression or unsupported runtime fallback is enabled. License scanning is offline/deterministic over lockfile-verified installed runtime workspaces, transitive dependencies and actual bundle contributors; missing/unknown/GPL-incompatible licenses fail closed. Runtime license notices are packaged under `dist/licenses/`. The report distinguishes conservative compatibility-only dependencies from redistributed bundle contents. Where upstream npm archives omit standalone licenses, [THIRD_PARTY_NOTICES](THIRD_PARTY_NOTICES) preserves exact source copyright lines and standard permission text as distributor-compiled notices, with pinned package/version/source/notice hashes; missing or drifting evidence fails the gate.

CI checks Node 22.12 and 24 on macOS, on Apple Silicon and Intel runners, including filesystem/ACL, atomicity, security and installed-package gates. `v*` release tags build once, create one audited tarball and complete Skill ZIP, and pass those same SHA-verified artifacts to an OIDC/provenance-only npm publish job on default `latest`, with no additional Alpha dist-tag. Release requires independent, content-pinned human evidence for real Orca and physical Intel acceptance, exactly bound to that package version, source revision, release build kind, CLI tarball SHA, Skill ZIP SHA, full bundle digest and runtime digest. Internal human receipt format is 3; canonical schemaVersion remains 1. Existing cases also require complete-copy cold start, automatic target preparation, source Pi discovery, T/A/N/history and protected-file byte evidence. All 14 cases are required, including actual minimum macOS 14.x and authenticated Claude `/design` acceptance; absent or UNRUN evidence blocks future Alpha. The `alpha-release` protected environment provides the receipt and SHA pin. Configure the npm Trusted Publisher and required reviewers before releasing. Local tests do not validate remote CI/OIDC, real Orca, minimum macOS or physical Intel gates, and create no release tag or publish. GPL-3.0-only; see [LICENSE](LICENSE).
