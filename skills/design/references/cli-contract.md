# Stable CLI contract

Resolve `SKILL_ROOT` from the absolute path of the loaded SKILL.md. Use `node "$SKILL_ROOT/scripts/designcanvas.mjs" <command> --project <absolute-project-root> --json --input <file|->`; this invokes the verified runtime bundled with that loaded Skill (or this checkout’s verified prebuilt runtime). See [first use](first-use.md). Run `prepare --project <absolute-project-root> --json` automatically before the first workflow command. No global CLI, project package, manual init or Skill link is needed. Stdin/file contains one JSON object with `schemaVersion: 1`. Store input files outside `.designcanvas/`. stdout is one envelope `{schemaVersion:1, ok:true, data:...}` or `{schemaVersion:1, ok:false, error:{code,message,retryable,details?}}`; diagnostics are on stderr. Check exit code and `ok` before continuing.

| Command | Input beyond schemaVersion |
| --- | --- |
| `prepare`, `task list`, `status`, `stop`, `doctor` | none |
| `init` | compatibility API only; explicitly installs a complete project Skill and initializes canonical data |
| `task create` | `name` |
| `task show`, `brief show`, `variant list`, `artboard list`, `snapshot list` | `taskId` |
| `brief set` | `taskId`, `baseTaskRevision`, `brief` (see brief template) |
| `variant create` | `taskId`, `baseTaskRevision`, optional `name` |
| `variant rename` | `taskId`, `baseTaskRevision`, `variantId`, `name` |
| `artboard create` | `taskId`, `baseTaskRevision`, `variantId`, `artboards` array |
| `artboard replace` | `taskId`, `baseTaskRevision`, `artboard` with existing `id` |
| `artboard export-html` | `taskId`, `artboardId` (read-only projection) |
| `context` | `taskId`, either `artboardId` with optional `nodeId`/`artboardRevision`, or `canvasItemId` alone; optional `taskRevision` for both |
| `snapshot create` | `taskId`, `baseTaskRevision`, `name` |
| `snapshot restore` | `taskId`, `baseTaskRevision`, `snapshotId` |
| `transaction apply` | `taskId`, `baseTaskRevision`, `operations` |
| `open` | `taskId` |
| `skill install`, `skill upgrade`, `skill unlink` | none; target is `--project` |
| `skill link` | `targetProject`: explicit absolute external test-project path |

An HTML artboard contains `name`, `semanticSlot`, `width`, `height`, `html`, and optional `id`. Provide static local content and exact dimensions from the confirmed brief. `task create` returns `data.taskId` and `data.taskRevision`; `variant create` returns `data.id`; transaction commits and `artboard create` return `data.revision`. Read `task show` when a command does not return a revision. Never assume revision increments across mixed operations.

`variant rename` changes only the existing variant name and returns `{taskId,revision,changedArtboards:[]}`. Names accept Chinese, English, and Unicode punctuation, including `极简 · Minimal`; empty or all-whitespace names fail validation. The equivalent transaction operation is `{type:"variant.rename",variantId:"UUID",name:"极简 · Minimal"}`. Both require the current `baseTaskRevision` and reject every stale base, including after unrelated edits. Variant and artboard identities, numbers, board revisions, objects, interactions, assets, comments, and retained snapshots stay intact. Rename creates no automatic snapshot. On conflict, read `task show` or `variant list` and resolve the name before submitting another edit. Never delete and recreate a variant to rename it.

`transaction apply` uses versioned operations, for example `{ "type": "node.patch", "artboardId": "UUID", "nodeId": "UUID", "path": ["style", "color"], "value": "#333333" }`. Binary import is an operation in that same transaction: `{ "type": "asset.import", "encoding": "base64", "mediaType": "image/png", "data": "CANONICAL_PADDED_BASE64" }`. Accepted declared types are PNG, JPEG, GIF, WebP, WOFF and WOFF2; the CLI validates actual passive container bytes. `data` may instead be a flat array of independent canonical base64 chunks, each at most 32 MiB encoded, so a full-size asset never requires one large string. Stream large JSON inputs from a file or stdin; do not assemble a huge string in an agent tool. One transaction's decoded input is bounded by the 500,000,000-byte total task quota; this is not a smaller per-file or online quota. No file paths, internal prepared handles, SVG/HTML, remote URLs or executables are accepted. The committed result contains `data.importedAssets:[{object,mediaType,byteLength}]`. Reference that returned ID as `/assets/<object>` in an artboard's passive image/CSS/font URL. Ownership retains unused imports until `{ "type": "asset.release", "object": "SHA256" }`; current artboard or retained snapshot references still retain and count the unique binary bytes after release. Restore restores ownership; deduplication counts the bytes once. Never write the object store directly or invent an `asset import` top-level command.

Read the published versioned schema before constructing other operations. On `REVISION_CONFLICT` or `STALE_TARGET`, read current minimal context and resolve the conflict; never silently force or retarget a write. On `PARTIAL_FAILURE`, inspect `error.details.results`; successes persist, retry only failures using the current revision. `doctor` is read-only for canonical/design data and returns redacted checks. It may reclaim proven-owned stale export staging and close its matching owned export tab; `skip` is not `pass`.

`context` requires one real target. For an artboard/node use `artboardId`; `nodeId` and `artboardRevision` require that board. For a free canvas text/note use `canvasItemId` without artboard/node fields; it returns `{taskId,taskRevision,canvasItem}`. Item context accepts an optional exact `taskRevision` and reports `STALE_TARGET` if it changed. A task-only/no-selection `context` request is `INVALID_INPUT`; use `task show` for task-level data, including an unconfirmed task with no boards. Do not invent board/node IDs to satisfy context input.

Free canvas text and notes are optional canonical `canvasItems` in schemaVersion 1. Each item is `{id,type:"text"|"note",x,y,width,text,style}`: a stable UUID; finite x/y; positive finite width; verbatim plain text; and strict style `{fontSize,fontWeight:"normal"|"bold",color,lineHeight,backgroundColor?,rotation?,paddingX?,paddingY?}`. Font size and line height are positive finite numbers, colors are six-digit `#rrggbb`, rotation is finite, and padding is finite/nonnegative. Text is never HTML and has no comment-body quota. Absent `canvasItems` reads as an empty collection without adding the field on unrelated writes. This optional extension requires the updated strict writable client; an older strict 0.2.0 client rejects its unknown fields rather than stripping and writing them back.

Use `transaction apply` with `{type:"canvas.item.create",item,index?}`, `{type:"canvas.item.patch",itemId,path,value}`, or `{type:"canvas.item.delete",itemId}`. Create appends by default; its optional insertion `index` is a safe integer from zero through the current collection length, allowing exact stacking restoration during Undo. Patch paths are exactly `["x"]`, `["y"]`, `["width"]`, `["text"]` or `["style",KEY]` for the listed safe style scalars. Identity/type and whole-style replacements are not patches. Create/delete require the current `baseTaskRevision`. Item property patches may safely replay only when bounded revision proof shows their paths untouched; deletion/recreation or snapshot restore invalidates that proof. Capture the base at edit/gesture start. On conflict, re-read that `canvasItemId`; do not silently retry against a newer base. Canvas items are design content, separate from comments and DOM nodes; artboard PNG/PDF output does not include them.

For a new design, display the actual `brief show` result as readable Markdown in conversation and obtain explicit confirmation of that exact revision. Persist confirmation, generate the confirmed artboards, and verify saved results with `artboard list` before `open`. Review stays in conversation without an extra UI confirmation or a separate Markdown file unless requested. On `PARTIAL_FAILURE`, open verified saved successes and report failures; if none saved, complete generation first.

The loaded Skill's `open` returns `DESIGN_NOT_READY` for a task with no saved artboards or canvas text/notes, before export cleanup, server startup, token issuance, or Orca calls. Stay in conversation and complete brief review, confirmation, or generation. Do not bypass through a direct/global CLI, raw navigation, or throwaway brief HTML. Saved design content can reopen even after an unconfirmed brief edit. Future-schema tasks can reopen read-only. This sequencing check is specific to the loaded Skill workflow; the low-level CLI remains available and does not prove conversational authorization.

`open` opens Studio automatically in the Orca per-worktree browser and prints no URL. Its result identifies the task, port, browser page, and reuse state. Never print or persist one-time URLs or browser tokens. `status` lists open task sessions; it does not select a current task. Exports support PNG 1×/2×/3× and PDF, using the current task/artboard revisions. Each artboard first uses a passive same-size/same-scale Orca capture calibration. `CAPTURE_FIDELITY_UNVERIFIED` fails that artboard explicitly without publishing its image; current oversized host captures may fail until Orca is repaired separately. Calibration does not certify arbitrary artboard rendering correctness.

The task-scoped feedback contract uses an explicit `--task <taskId>` on every `comments` and `view` command; there is no implicit current task:

| Command | Input beyond schemaVersion |
| --- | --- |
| `comments list --task <taskId> --json` | none; returns comments and their independent sidecar revision |
| `comments resolve --task <taskId> --json --input -` | `baseRevision` plus `commentIds` or `all: true` |
| `comments clear --task <taskId> --json --input -` | `baseRevision`; clears only resolved comments |
| `view --task <taskId> --json` | none; returns live active artboard, separate `selectedNodeIds`/`selectedCanvasItemIds`, visible artboards, and dirty state |

These feedback commands are available in DesignCanvas CLI 0.2.0. If an older installed CLI reports an unavailable command, report that limitation rather than fabricating live state or editing a sidecar. Read view and comments before applying feedback, then read `context` for each real node/artboard or selected canvas item. Resolve only addressed comments with the current comments revision. Stale comment anchors and revision conflicts require fresh context, never guessed targets.

Comment bodies are plain text, at most 4096 characters. Studio owns canvas comments in `.designcanvas/tasks/<taskId>/comments.json`; the core sidecar API owns private atomic revisioned writes. Comments never enter canonical task manifests, snapshots, or exports. Bodies may appear only on `comments list --json` stdout, never in logs, diagnostics, runtime descriptors, or telemetry. Orca owns real application-page annotations and their lifecycle; use Orca to read them. Element-level Studio comments apply only inside the Studio canvas.

## Workflow evidence

The loaded `node "$SKILL_ROOT/scripts/workflow.mjs"` reads JSON stdin and returns a decision, never performing writes or interpreting natural language. It cannot authenticate conversation evidence: the agent must compare each quote and reference against the actual user messages. It is not a security boundary or a replacement for confirmation.

Use `schemaVersion:1`, `intent` (`design`, `implement`, or `coding`), and `request:{messageId,quote}` for the initiating user message. For design, add `contextInspected:true` after inspection and `missingAssets:[{purpose,selection,evidence:{messageId,quote}}]`. Each missing asset has one unique `purpose` and one `selection`; duplicates require clarification even when their selections agree. `selection` is exactly one of `network-search`, `imagegen`, `placeholder`; omit it when the user merely lists choices. Include every missing key asset. An empty array means no missing assets.

After CLI brief write and display, include `taskId` and `brief:{taskId,revision,written:true,shown:true}`. Add `confirmation:{taskId,briefRevision,evidence:{messageId,quote}}` only for explicit confirmation of that displayed revision. Use a freshly read revision, not “latest”. The result `generate` permits confirmed brief persistence and one initial variant plus all confirmed artboards; ongoing edits retain existing variants.

For implementation, set `intent:"implement"` only for an explicit apply/implement request. Include `target:{kind:"task"|"snapshot",id,namedByUser:true,resolved:true}` after resolving the user-named target through the CLI. Leave unresolved references out; never translate “刚才那个” or “latest” into an ID yourself. `applicationAuthorized:true` applies only to that named target and requested scope.

Decisions include `next`, `cliCalls`, `assetActions`, `applicationAuthorized`, and `canonicalWriteChannel:"cli"`. `cliCalls` describes the next permitted phase; it does not contain complete payloads. Supply payloads from actual context and the versioned schema. Only the current phase's actions are permitted; re-run after new evidence. Ordinary coding remains governed by the original coding request, outside this design helper.
