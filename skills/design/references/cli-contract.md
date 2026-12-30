# Stable CLI contract

Resolve `SKILL_ROOT` from the absolute path of the loaded SKILL.md. Use `node "$SKILL_ROOT/scripts/designcanvas.mjs" <command> --project <absolute-project-root> --json --input <file|->` to invoke the runtime for that Skill. Run `prepare --project <absolute-project-root> --json` automatically before the first workflow command. A Skill installed from GitHub fetches its pinned npm package during preparation. See [first use](first-use.md) for source and portable installations. No global CLI, project package, manual init or Skill link is needed. Except for the streaming command below, stdin/file contains one JSON object with `schemaVersion: 1`. Store input files outside `.designcanvas/`. For ordinary commands stdout is one envelope `{schemaVersion:1, ok:true, data:...}` or `{schemaVersion:1, ok:false, error:{code,message,retryable,details?}}`; diagnostics are on stderr. Check exit code and `ok` before continuing.

| Command | Input beyond schemaVersion |
| --- | --- |
| `prepare`, `task list`, `status`, `stop`, `doctor` | none |
| `init` | compatibility API only; explicitly installs a complete project Skill and initializes canonical data |
| `task create` | `name` |
| `task show`, `variant list`, `artboard list`, `snapshot list` | `taskId` |
| `brief show` | `taskId`, optional `includeVersion` and `snapshotId` |
| `brief set` | `taskId`, `baseTaskRevision`, `brief` (see brief template), `designScope` to start a versioned review, `briefReviewId` to confirm it |
| `variant create` | `taskId`, `baseTaskRevision`, optional `name` |
| `variant rename` | `taskId`, `baseTaskRevision`, `variantId`, `name` |
| `artboard create` | `taskId`, `baseTaskRevision`, `variantId`, `artboards` array |
| `artboard replace` | `taskId`, `baseTaskRevision`, `artboard` with existing `id` |
| `artboard export-html` | `taskId`, `artboardId` (read-only projection) |
| `context` | `taskId`, either `artboardId` with optional `nodeId`/`artboardRevision`, or `canvasItemId` alone; optional `taskRevision` for both |
| `snapshot create` | `taskId`, `baseTaskRevision`, `name`, optional `designScope`, `briefReviewId` for a reviewed delivery |
| `snapshot restore` | `taskId`, `baseTaskRevision`, `snapshotId` |
| `transaction apply` | `taskId`, `baseTaskRevision`, `operations` |
| `feedback show` | Read a historical batch with `taskId`, `batchId` and `--json` |
| `open` | `taskId`, optional `browser`, `connectionId`, and `browserPageId` (see [opening Studio](#opening-studio)) |
| `skill install`, `skill upgrade`, `skill unlink` | none; target is `--project` |
| `skill link` | `targetProject`: explicit absolute external test-project path |

An HTML artboard contains `name`, `semanticSlot`, `width`, `height`, `html`, and optional `id`. Provide static local content and exact dimensions from the confirmed brief. `task create` returns `data.taskId` and `data.taskRevision`; `variant create` returns `data.id`; transaction commits and `artboard create` return `data.revision`. Read `task show` when a command does not return a revision. Never assume revision increments across mixed operations.

HTML artboard input also accepts `canvasGroup`, a short feature or flow name such as `"Checkout"`. Within a variant, Studio and canvas PDF place artboards of the same group together. Groups start on separate rows, and long groups wrap. HTML replacement preserves saved positions and keeps the group when `canvasGroup` is omitted.

`snapshot create` with `designScope:"canvas"|"artboard"|"element"` requires a descriptive `name` and the revision of the verified design. A version snapshot runs in its own transaction. The CLI adds the version and scope to the name, for example `v1.0.1 · Element · Clarify the checkout button label`. Reserve the full `vMAJOR.MINOR.PATCH · Scope · Description` format for design versions. Numbering is local to the task and starts at `v1.0.0`. Canvas advances the first number and resets both following numbers. Artboard advances the second number and resets the third. Element advances the third number. Without `designScope`, the command keeps ordinary manual snapshot behavior. The returned `data.name` is the full version name. The snapshot's `taskRevision` identifies the content saved in it. Use `task show` to get the current revision for the next write.

`variant rename` changes only the existing variant name and returns `{taskId,revision,changedArtboards:[]}`. Names accept Chinese, English, and Unicode punctuation, including `极简 · Minimal`; empty or all-whitespace names fail validation. The equivalent transaction operation is `{type:"variant.rename",variantId:"UUID",name:"极简 · Minimal"}`. Both require the current `baseTaskRevision` and reject every stale base, including after unrelated edits. Variant and artboard identities, numbers, board revisions, objects, interactions, assets, comments, and retained snapshots stay intact. Rename creates no automatic snapshot. On conflict, read `task show` or `variant list` and resolve the name before submitting another edit. Never delete and recreate a variant to rename it.

`transaction apply` uses versioned operations, for example `{ "type": "node.patch", "artboardId": "UUID", "nodeId": "UUID", "path": ["style", "color"], "value": "#333333" }`. Binary import is an operation in that same transaction: `{ "type": "asset.import", "encoding": "base64", "mediaType": "image/png", "data": "CANONICAL_PADDED_BASE64" }`. Accepted declared types are PNG, JPEG, GIF, WebP, WOFF and WOFF2; the CLI validates actual passive container bytes. `data` may instead be a flat array of independent canonical base64 chunks, each at most 32 MiB encoded, so a full-size asset never requires one large string. Stream large JSON inputs from a file or stdin; do not assemble a huge string in an agent tool. One transaction's decoded input is bounded by the 500,000,000-byte total task quota; this is not a smaller per-file or online quota. No file paths, internal prepared handles, SVG/HTML, remote URLs or executables are accepted. The committed result contains `data.importedAssets:[{object,mediaType,byteLength}]`. Reference that returned ID as `/assets/<object>` in an artboard's passive image/CSS/font URL. Ownership retains unused imports until `{ "type": "asset.release", "object": "SHA256" }`; current artboard or retained snapshot references still retain and count the unique binary bytes after release. Restore restores ownership; deduplication counts the bytes once. Never write the object store directly or invent an `asset import` top-level command.

Read the published versioned schema before constructing other operations. On `REVISION_CONFLICT` or `STALE_TARGET`, read current minimal context and resolve the conflict; never silently force or retarget a write. On `PARTIAL_FAILURE`, inspect `error.details.results`; successes persist, retry only failures using the current revision. `doctor` is read-only for canonical/design data and returns redacted checks. It may reclaim proven-owned stale export staging and close its matching owned export tab; `skip` is not `pass`.

`context` requires one real target. For an artboard/node use `artboardId`; `nodeId` and `artboardRevision` require that board. For a free canvas text/note use `canvasItemId` without artboard/node fields; it returns `{taskId,taskRevision,canvasItem}`. Item context accepts an optional exact `taskRevision` and reports `STALE_TARGET` if it changed. A task-only/no-selection `context` request is `INVALID_INPUT`; use `task show` for task-level data, including an unconfirmed task with no boards. Do not invent board/node IDs to satisfy context input.

Free canvas text and notes are optional canonical `canvasItems` in schemaVersion 1. Each item is `{id,type:"text"|"note",x,y,width,text,style}`: a stable UUID; finite x/y; positive finite width; verbatim plain text; and strict style `{fontSize,fontWeight:"normal"|"bold",color,lineHeight,backgroundColor?,rotation?,paddingX?,paddingY?}`. Font size and line height are positive finite numbers, colors are six-digit `#rrggbb`, rotation is finite, and padding is finite/nonnegative. Text is never HTML and has no comment-body quota. Absent `canvasItems` reads as an empty collection without adding the field on unrelated writes. This optional extension requires the updated strict writable client; an older strict 0.2.0 client rejects its unknown fields rather than stripping and writing them back.

Use `transaction apply` with `{type:"canvas.item.create",item,index?}`, `{type:"canvas.item.patch",itemId,path,value}`, or `{type:"canvas.item.delete",itemId}`. Create appends by default; its optional insertion `index` is a safe integer from zero through the current collection length, allowing exact stacking restoration during Undo. Patch paths are exactly `["x"]`, `["y"]`, `["width"]`, `["text"]` or `["style",KEY]` for the listed safe style scalars. Identity/type and whole-style replacements are not patches. Create/delete require the current `baseTaskRevision`. Item property patches may safely replay only when bounded revision proof shows their paths untouched; deletion/recreation or snapshot restore invalidates that proof. Capture the base at edit/gesture start. On conflict, re-read that `canvasItemId`; do not silently retry against a newer base. Canvas items are design content, separate from comments and DOM nodes; artboard PNG/PDF output does not include them.

For a new or updated brief, save it with `confirmed:false` and the intended `designScope`. `brief show` with `includeVersion:true` returns `{brief,version,taskRevision}`; without it, the command returns the brief body. Both return `null` if a brief is absent. Use `version.version` as the review heading. A saved draft has `version.status:"draft"` and a `version.reviewId`. Edits for the same scope keep the version and issue a fresh review ID.

Show the actual brief as readable Markdown and obtain explicit confirmation of that content. Save that same body with `confirmed:true`, the current `baseTaskRevision`, and the shown `briefReviewId`. Generate the confirmed artboards and verify them with `artboard list`. Save the completed delivery with `snapshot create` using the same `briefReviewId` and scope. The snapshot saves the approved brief alongside the canvas under the reviewed version. A stale or changed review is rejected. If a restored draft's target version was already published, its status is `stale`. Save and show a new draft before requesting approval for the next available version.

To read the brief saved with an older version, pass its ID from `snapshot list` as `snapshotId` to `brief show`. With `includeVersion:true`, a published version returns its own number and snapshot ID. An existing brief that is neither in a design version nor assigned to a review returns status `unassigned` and a suggested next Canvas version. To use it in a review, save it with the intended scope.

Record the completed delivery before `open` for ordinary generation. Live drawing opens after the first verified section and records the version after the completed delivery. On `PARTIAL_FAILURE`, open verified saved successes and report failures. If none saved, complete generation first.

The loaded Skill's `open` returns `DESIGN_NOT_READY` for a task with no saved artboards or canvas text/notes, before export cleanup, server startup, token issuance, or Orca calls. Stay in conversation and complete brief review, confirmation, or generation. Do not bypass through a direct/global CLI, raw navigation, or throwaway brief HTML. Saved design content can reopen even after an unconfirmed brief edit. Future-schema tasks can reopen read-only. This sequencing check is specific to the loaded Skill workflow; the low-level CLI remains available and does not prove conversational authorization.

## Permission recovery

Run the loaded command normally first. Handle a clear sandbox denial as follows.

- `DISTRIBUTION_CACHE_PERMISSION` during `prepare` or command startup requires access to the private runtime cache. A sandbox `EPERM` or `EACCES` before execution may also identify the blocked path.
- `SERVER_LISTEN_DENIED` during `open` requires permission to listen on loopback. `RUNTIME_ACCESS_DENIED` during service inspection requires runtime file or loopback access. Preserve the running service and its descriptor.
- When the command was blocked before its action, request approval once for that exact invocation. In Codex, set `sandbox_permissions: "require_escalated"` and a short `justification` on the shell tool call if supported. Keep the same script, project, arguments and input. Never pass these fields to the CLI or request a permanent rule. Each browser handshake call and the `draw stream` process may need its own approval. Preserve the stream's writable stdin and wait for a successful header before sending components.
- If approval is denied, unavailable or ineffective, stop and report the blocked step and saved progress. If the chat lacks permission requests, suggest opening the same project in a local Codex thread. Resume by checking the saved task ID, revision and boards before continuing. A request to open a task alone never authorizes edits.

Never replay a stream after a header was accepted, a transport failure, cancellation or an uncertain write. Inspect saved state first. Keep the normal Stop and stale-draft rules. Do not restart Studio, change global permissions or bypass lock or identity checks.

## Live drawing

In local sessions with streaming input, keep the usual brief confirmation and asset choices. Save a meaningful first section of the first board at its final dimensions and group. Verify it with `artboard list` and [open Studio](#opening-studio) automatically. Wait for the selected browser to connect, then immediately start `draw stream` before writing more UI. Keep the same tab. Draw one board at a time using the main conversation. Send each complete component (e.g. a chart, card or navigation bar) as soon as you write it. Avoid building templates for the full page in advance.

The header shows **Preparing** while the stream awaits its first component, **Drawing** with the actual accepted block count, then **Saving** and **Completed** after a successful save. The completion badge applies to the saved board revision in this Studio service. Click progress to fit the board or **Show drawing** to find it offscreen. Stop discards pending components and keeps the saved first section. On Stop, `DRAW_CANCELLED` or `DRAW_STALE`, check what was saved, report it and stop without retrying or starting another board.

### Stream components from the current conversation

Start this single command with writable stdin (for Codex shell tools use a fresh, dedicated PTY with tty=true and a short yield, disabling echo and canonical line buffering there only. With a pipe omit the stty command). Keep its returned process session ID. Use the loaded Skill path and current project throughout.

```sh
stty -echo -icanon min 1 time 0 && node "$SKILL_ROOT/scripts/designcanvas.mjs" draw stream --project "$PROJECT_ROOT" --task "$TASK_ID" --json --input -
```

For the first board, send the header immediately after open. To start in a single tool call you can instead pass `--input "$HEADER_FILE"` pointing to a temporary JSON file containing only the header. All later records still come from stdin. Keep the stream open while writing the UI.

Plan the remaining layout in the header before writing the detailed HTML. Include `regions` in visual order, excluding the saved header. Give each rectangle `x`, `y`, `width`, `height` in unscaled board pixels. Keep rectangles inside the board. Each takes one HTML record by default. Use `blocks` to group consecutive records into one area, for example two cards in a row. Send complete sections in the same order and with the same bounds. Keep the plan short. Omit it when placement depends on unknown content. Studio shows dashed guides and removes each one when its last block appears. These guides never change element layout or enter exports. The same option works with `draw generate`.

Studio infers the expected count from the sum of planned blocks. Without a plan, include `expectedCount` (1–128) in the header if the exact number of blocks is known. Finish will require that count. Send one complete JSON record plus a newline at a time through that process's stdin. Substitute the saved artboard ID and current task revision. Each line returns its own success/error envelope. Wait for the header to succeed before sending blocks. Compose each new block after sending its predecessor. Do not precompute an entire page for later playback.

```jsonl
{"schemaVersion":1,"artboardId":"<artboard UUID>","baseTaskRevision":4,"regions":[{"x":0,"y":70,"width":800,"height":200},{"x":0,"y":270,"width":800,"height":80}]}
{"html":"<section style='height:200px;box-sizing:border-box;padding:24px'>First content section</section>"}
{"html":"<footer style='height:80px;box-sizing:border-box;padding:24px'>Footer</footer>"}
{"finish":true}
```

For **each subsequent board**, wait for a successful finish and verify the preceding board. Keep Studio open. Start a fresh stream with this alternative first record using the current task revision. It saves one real first section and starts Preparing in the same request. Do not run a separate artboard create for that board.

```jsonl
{"schemaVersion":1,"baseTaskRevision":5,"variantId":"<variant UUID>","regions":[{"x":20,"y":100,"width":350,"height":180},{"x":20,"y":300,"width":350,"height":400,"blocks":2}],"artboard":{"name":"Records","semanticSlot":"records","width":390,"height":844,"canvasGroup":"App","html":"<body style='position:relative'><header style='padding:24px'>Records</header></body>"}}
```

Read the returned `artboardId` and new `baseTaskRevision`. Verify the saved section with `artboard list` and continue with HTML records, then finish. If a create response is lost, re-read the task before attempting any further writes.

Each HTML block appends complete static HTML children of the board body. Use inline styles, without body attributes, style sheets or hidden nodes. Reuse the base board's layout. The preview is temporary. Each block returns a count and server timestamps in milliseconds. A null `visibleAt` means Studio did not acknowledge visibility within 1.5 seconds. Do not resend an accepted block. Only `finish` saves all blocks in one revision. Use `{"cancel":true}` instead to discard them. EOF without finish cancels, and idle previews expire after three minutes. One drawing per task, at most 128 blocks, 128 Ki characters per HTML block and 2 MiB of HTML total. After conflicts or an unknown finish outcome re-read task and board before taking further action. Verify final content and create the design version only after completion. A partial drawing is not a completed design.

### Live revisions

For a requested change to a saved board, read `task show` and fresh `context` with the existing artboard ID. Check target IDs and the current task revision. Take a snapshot before a major change, then refresh the revision. Open or reuse the task in [Studio](#opening-studio) and start [the same stream command](#stream-components-from-the-current-conversation) immediately. Keep a single active board. Wait for each acknowledgement and send each requested edit as you make it. Avoid one-shot replacements for supported changes.

For focused changes, send this form using real IDs and the current revision. Omit `expectedCount` when uncertain. Each edit counts once.

```jsonl
{"schemaVersion":1,"artboardId":"<existing board UUID>","baseTaskRevision":7,"mode":"edit","expectedCount":2}
{"edit":{"nodeId":"<button UUID>","text":"Continue","style":{"background-color":"#2748ed","padding":"12px 20px"}}}
{"edit":{"nodeId":"<section UUID>","html":"<section style='display:flex;gap:12px'><strong>Summary</strong><span>3 items</span></section>"}}
{"finish":true}
```

- Use `text` for plain text on a leaf element, `style` for a partial map of CSS properties, or both. A null CSS value removes an inline declaration. Change layout with CSS on the container or individual children.
- Use `edit.html` for an explicitly requested subtree replacement with one visible root and inline styles. It retains the target ID. Preserve relevant descendant IDs via `data-dc-id`, especially prototype links. Use `{"edit":{"nodeId":"<UUID>","remove":true}}` for a requested deletion. A top-level `{"html":"..."}` still appends a section. Never target a hidden or locked element.
- For a requested whole-board redraw at the same dimensions, send the same header with `mode:"redesign"`. Send ordinary top-level HTML blocks one at a time. The first block replaces the body contents in the preview. Later blocks append. Keep the wrapper, existing styles, board identity, group and prototype triggers in mind. Preserve linked node IDs.
- Only `finish` saves the draft, in one revision. Stop or cancel restores the original. Verify saved content with `context` before starting the next board or resolving comments. Follow the same cancellation and permission rules as new drawings. For unsupported operations such as resizing the board itself, use the applicable versioned CLI operation outside the stream and verify it separately.

### Optional additional model turn

Only use `draw generate` if the user explicitly requests a separate Codex model turn. Explain the extra usage. The command starts an isolated ephemeral Codex app-server session with an empty working directory and the local Codex login. Supply the approved dimensions, remaining bounds, typography, palette, copy and data. Keep secrets and private project files out.

Use the matching browser value `"orca"` or `"codex"` **after** the normal open handshake. Set the board body to position:relative when using absolute coordinates. For repeated cards, labels or chart marks, define trusted static inline HTML templates and have the model supply compact arrays. Slots {0}, {1} and so on are zero-based, HTML-escaped strings or numbers. Prefer slots in text and numeric layout positions. Require the exact element count when known. Send one JSON object including the **current** revision and artboard UUID. For example, on an 800px wide board with a saved 70px header:

```sh
node "$SKILL_ROOT/scripts/designcanvas.mjs" draw generate --project "$PROJECT_ROOT" --task "$TASK_ID" --input - --json <<'JSON'
{"schemaVersion":1,"artboardId":"<artboard UUID>","baseTaskRevision":2,"browser":"orca","expectedCount":3,"templates":{"card":"<div style='position:absolute;left:{0}px;top:96px;width:220px;padding:12px;background:white;border-radius:12px'>{1}</div>"},"prompt":"Draw three cards. Output one [card name, left in pixels, title] record per line using template name card. Left positions 20, 278, 536. Titles in order are Inbox, In progress, Done."}
JSON
```

If templates are omitted, the model supplies complete inline-styled div elements, one per line. The command handles the end marker, compares the streamed text with the completed response and commits once. Do not send a separate finish. While it runs, keep Studio visible. Missing individual `timings[].visibleAt` can mean an element was grouped with a later update or not visible. Verify the saved board visually and with `artboard list` and `context`. On a technical failure, re-read the saved revision and content. Report the failure and wait for a new request before switching modes. Do not duplicate elements, automatically repeat model requests, or count a preview as saved.

## Opening Studio

Open the verified task automatically in the active local workspace or conversation. For sandbox denials during either call, follow [permission recovery](#permission-recovery).

- In an Orca workspace, run the loaded script with `open --task <taskId> --json`. The CLI verifies the local workspace and opens or reuses its Studio tab. A terminal outside Orca can explicitly select a registered local Orca workspace with `browser:"orca"` in the input.
- In an independent Codex desktop conversation with a callable in-app browser, use the current conversation's built-in browser tools and set `browser:"codex"` in the open input. In an independent local Claude Desktop session with a callable Browser pane, use its live local-page tools and set `browser:"claude"`. Confirm the host from available tools and their documented scope. The agent name or environment variables alone do not prove a usable local tab.
- In other local macOS sessions, including Pi Agent in Ghostty, run the loaded script with `open --task <taskId> --json` once. It launches the system default browser and waits for Studio to load. Require `browser:"system"`, `opened:true` and the intended task ID. No second call, browser tool, Connection ID, or manual navigation is needed. To explicitly request this browser, pass `{"schemaVersion":1,"browser":"system"}` via `--input -`.
- In SSH or CI, keep the saved design available for reopening locally. If a selected browser fails, report the error without launching another browser or exposing a URL, port or credential. After a timeout, check the intended tab before retrying.

For Codex or Claude, complete both calls during the same interaction:

1. Run `open --task <taskId> --json --input -` with `{"schemaVersion":1,"browser":"codex"}` (or `"claude"`). Require `opened:false` and the expected `taskId` in the response. Use its port to construct the local connection page `http://127.0.0.1:<port>/connect` only in the current built-in browser tool. Reuse a tab only if the current conversation's browser identifies it as this exact loopback Studio origin. Otherwise create a visible tab in that browser.
2. Read the visible Connection ID from the page you just opened. Send it as `connectionId` with the same `browser` and task to the same CLI command. Include `browserPageId` when the active tool exposes a stable page ID containing only letters, digits, underscore, dot, colon, or hyphen. Omit it when unavailable. The Connection ID is public correlation metadata. The browser keeps its HttpOnly proof locally.
3. Require `opened:true` for the intended task and check the same tab has loaded Studio. After an expired connection, restart at step 1. After a timeout or unknown outcome, inspect the intended tab before retrying. Keep URLs and credentials out of user replies, logs, and files. Use the host's normal tool confirmation if it requires one.

`status` lists confirmed open sessions without selecting a current task. `stop` stops the local service and closes any managed Orca tabs it can still verify. Conversation tabs and system browser tabs stay open.

Exports use the packaged system WebKit helper for PNG at 1×, 2×, or 3× and both PDF layouts. The helper runs independently of the Studio tab. Each artboard first uses a passive calibration at the requested geometry and scale. `CAPTURE_FIDELITY_UNVERIFIED` means the affected artboard could not be captured reliably. Set `DESIGNCANVAS_EXPORT_BACKEND=orca` before starting the CLI or Studio service to explicitly use the Orca renderer.

The task-scoped feedback contract uses an explicit `--task <taskId>` on every `comments` and `view` command; there is no implicit current task:

| Command | Input beyond schemaVersion |
| --- | --- |
| `comments list --task <taskId> --json` | returns all comments, independent comments revision, taskRevision, anchorStates, staleIds, openCount and openIds |
| `comments resolve --task <taskId> --json --input -` | `baseRevision` plus explicit `commentIds` for verified comments. Response comments cover those IDs only. openCount and openIds cover the entire task |
| `comments clear --task <taskId> --json --input -` | `baseRevision`; clears only resolved comments |
| `view --task <taskId> --json` | none; returns live active artboard, separate `selectedNodeIds`/`selectedCanvasItemIds`, visible artboards, and dirty state |

Use all live Open IDs for an ordinary feedback request. Only a selection or batch specified in the current request narrows it. After processing, re-run `comments list` and report the remaining task-wide count, including out-of-scope items. Older CLIs may omit summary fields. In that case count all entries with `status === "open"` from the full list.

`anchorStates` maps comment IDs to `current`, `changed`, `missing` or `unverified`. These reflect saved element content and metadata, not computed appearance. Check current context before editing. `staleIds` includes all non-current anchors for compatibility. Neither field filters Open IDs.

These feedback commands are available in DesignCanvas CLI 0.2.0. If an older installed CLI reports an unavailable command, report that limitation rather than fabricating live state or editing a sidecar. Read view and comments before applying feedback, then read `context` for each real node/artboard or selected canvas item. Resolve only addressed comments with the current comments revision. Stale comment anchors and revision conflicts require fresh context, never guessed targets.

Comment bodies are plain text, at most 4096 characters. Studio owns canvas comments in `.designcanvas/tasks/<taskId>/comments.json`; the core sidecar API owns private atomic revisioned writes. Comments never enter canonical task manifests, snapshots, or exports. Bodies may appear only on `comments list --json` stdout, never in logs, diagnostics, runtime descriptors, or telemetry. Orca owns real application-page annotations and their lifecycle; use Orca to read them. Element-level Studio comments apply only inside the Studio canvas.

## Workflow evidence

The loaded `node "$SKILL_ROOT/scripts/workflow.mjs"` reads JSON stdin and returns a decision, never performing writes or interpreting natural language. It cannot authenticate conversation evidence: the agent must compare each quote and reference against the actual user messages. It is not a security boundary or a replacement for confirmation.

Use `schemaVersion:1`, `intent` (`design`, `revise`, `implement`, or `coding`), and `request:{messageId,quote}` for the initiating user message. For design and revisions, add `contextInspected:true` after inspection and `missingAssets:[{purpose,selection,evidence:{messageId,quote}}]`. Each missing asset has one unique `purpose` and one `selection`; duplicates require clarification even when their selections agree. `selection` is exactly one of `network-search`, `imagegen`, `placeholder`; omit it when the user merely lists choices. Include every missing key asset. An empty array means no missing assets.

For an explicit request to change an existing board, use `intent:"revise"` with the user request and `taskId`, `artboardId`, and `baseTaskRevision` from current context. Set `briefRequired:true` when revising an existing brief. Resolve comments only after verification under the feedback rules. Reading feedback alone does not authorize a revision.

After CLI brief write and display, include `taskId` and `brief:{taskId,version,reviewId,written:true,shown:true}` using the version and review ID returned by `brief show`. Add `confirmation:{taskId,version,reviewId,evidence:{messageId,quote}}` only for explicit confirmation of that displayed content. The result `generate` permits brief confirmation and initial generation. For a revision with a brief, `revise` permits persisting that confirmation and revising the existing design.

For implementation, set `intent:"implement"` only for an explicit apply/implement request. Include `target:{kind:"task"|"snapshot",id,namedByUser:true,resolved:true}` after resolving the user-named target through the CLI. Leave unresolved references out; never translate “刚才那个” or “latest” into an ID yourself. `applicationAuthorized:true` applies only to that named target and requested scope.

Decisions include `next`, `cliCalls`, `assetActions`, `applicationAuthorized`, and `canonicalWriteChannel:"cli"`. `cliCalls` describes the next permitted phase; it does not contain complete payloads. Supply payloads from actual context and the versioned schema. Only the current phase's actions are permitted; re-run after new evidence. Ordinary coding remains governed by the original coding request, outside this design helper.

## Direct human terminal output

The agent invocation above uses `--json` and an explicit full task UUID. `task list` and `task show` include `designVersion` for supported tasks alongside `taskRevision`. Use `designVersion.label` to describe the saved canvas and `taskRevision` for revision-checked writes. JSON, piped streams, CI, and detected coding-agent environments require an explicit task for `open`. `--input -` and input files use the strict automation contract.

For people invoking the CLI directly, `task list` without `--json` shows the short ID, variant count, artboard count, design version, and name. The `VERSION` column, the `open` success message, and Studio use the same version label. Short IDs are unique UUID prefixes in that listing, starting at 8 characters and lengthening for collisions. Copy an ID into `open SHORT_ID` or `open --task SHORT_ID`. Resolution is case-insensitive and local to the selected project. An unknown or ambiguous prefix fails before server or Orca effects. List again or use a longer prefix or full UUID. Other commands and JSON input `taskId` fields still require full UUIDs.

Bare `open` can choose saved tasks only when both streams are TTYs and no unattended context is detected. One task opens directly. Multiple tasks use arrow keys and Enter. Escape, Ctrl-C, or EOF cancels before Studio or Orca effects. The loaded Skill still checks brief confirmation and saved design content before opening Studio. Human open output prints no navigation URL or browser token.

`open UUID --project <absolute-project-root> --json` accepts one full task UUID after `open` and is equivalent to `open --task UUID`. Either CLI argument also accepts a canonical UUID prefix of 8–35 characters; preserve the UUID's hyphens. Flags may appear before or after the ID. Positional and `--task` selectors may occur together only when each resolves unambiguously to the same task. Repeated flags, extra positional arguments, malformed IDs, and conflicting IDs fail before server or Orca effects. Explicit JSON input remains strict: its `taskId` must be a full UUID and agree with the resolved task. Agent invocations continue to use full UUIDs and `--json`. Positional task IDs apply only to `open`; task-scoped feedback commands still require a full UUID through `--task`.

`export png|pdf` accepts optional `exportName` and `overwrite`. `exportName` is a trimmed filename stem, at most 200 UTF-8 bytes, without path separators, control characters, or a dot-only name. `overwrite` defaults to `false`. Send `true` only after an explicit Replace choice. Save As sends a new stem with `overwrite:false`.

If any selected artboard fails during PDF replacement, the existing PDF and its sidecar are retained. An export to a new PDF can still include the successful artboards.

Without a stem, outputs remain `export.pdf` or `<artboardId>.png` with `manifest.json`. Custom names use `<stem>.pdf` with `<stem>.pdf.manifest.json`, or `<stem>-<artboardId>.png` with `<stem>.png.manifest.json`. PDF stem `export` is case-insensitive and selects the legacy pair. Reports optionally include `conflicts` (colliding basenames). Existing files changed during capture are not silently replaced. `EXPORT_METADATA_CONFLICT` requires Save As because the sidecar is unrelated, malformed, or too large. `CLEANUP_FAILED` may retain successful result rows and recovery paths. `ROLLBACK_FAILED` means restoration is uncertain. Do not automatically retry an unknown transport outcome.

Optional `pdfLayout:"pages"|"canvas"` defaults to `pages`. `canvas` writes one PDF page containing selected boards in canonical Studio canvas order and positions at zoom 1, with one proportional scale capped at 14400 pt. Unselected boards still determine canonical placement; failed selected boards leave gaps. Optional `canvasPresentation:{"theme":"dark","zoom":0.5}` includes the Studio background, task/variant headings, board names, and 32 CSS pixels of outer padding. It requires PDF `pdfLayout:"canvas"`. `theme` is `dark`, `light`, or `warm`; `zoom` is a finite number from 0.1 through 8. Studio sends its live theme and precise zoom, which determine canonical variant spacing and inverse-zoom caption size. Without this field, raw canvas behavior at zoom 1 is unchanged. The renderer captures Unicode captions in one bounded, passive page using system fonts. Long section headings ellipsize at 600 CSS pixels; board labels fit their screen width, up to the bounded 4096 CSS pixel slot. Caption capture failure prevents publication of a plain fallback PDF. Controls, grid, outside text/notes, and private comments are always excluded. PNG rejects `pdfLayout:"canvas"`. PDF reports include `pageCount` (actual newly written pages, 0 if none) and `pdfLayout`; `results` always counts artboards and retains task/artboard revisions.

Optional `includeManifest:boolean` defaults to `true`. With `false`, only artifacts are inspected/published/replaced; existing sidecars are ignored and the report omits `manifest`. Diagnostics, partial-failure rows and recovery paths remain in JSON stdout. For a named canvas deliverable, use `export pdf --json --input -` with `{"schemaVersion":1,"taskId":"<resolved-full-task-UUID>","outputDirectory":"/absolute/output","exportName":"Checkout review","pdfLayout":"canvas","canvasPresentation":{"theme":"dark","zoom":0.5},"includeManifest":false,"overwrite":false}`. Use `includeManifest:false` for artifact-only PNG exports too. Keep `overwrite:false` until the user explicitly chooses Replace.
