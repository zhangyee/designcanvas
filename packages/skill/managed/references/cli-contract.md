# Stable CLI contract

Use `designcanvas-cli <command> --project <project-root> --json --input <file|->`. Stdin/file contains one JSON object with `schemaVersion: 1`. Store input files outside `.designcanvas/`. stdout is one envelope `{schemaVersion:1, ok:true, data:...}` or `{schemaVersion:1, ok:false, error:{code,message,retryable,details?}}`; diagnostics are on stderr. Check exit code and `ok` before continuing.

| Command | Input beyond schemaVersion |
| --- | --- |
| `init`, `task list`, `status`, `stop` | none |
| `task create` | `name` |
| `task show`, `brief show`, `variant list`, `artboard list`, `snapshot list` | `taskId` |
| `brief set` | `taskId`, `baseTaskRevision`, `brief` (see brief template) |
| `variant create` | `taskId`, `baseTaskRevision`, optional `name` |
| `artboard create` | `taskId`, `baseTaskRevision`, `variantId`, `artboards` array |
| `artboard replace` | `taskId`, `baseTaskRevision`, `artboard` with existing `id` |
| `artboard export-html` | `taskId`, `artboardId` (read-only projection) |
| `context` | `taskId`, optional `artboardId`, `nodeId`, `taskRevision`, `artboardRevision` |
| `snapshot create` | `taskId`, `baseTaskRevision`, `name` |
| `snapshot restore` | `taskId`, `baseTaskRevision`, `snapshotId` |
| `transaction apply` | `taskId`, `baseTaskRevision`, `operations` |
| `open` | `taskId` |
| `skill install`, `skill upgrade`, `skill unlink` | none; target is `--project` |
| `skill link` | `targetProject`: explicit absolute external test-project path |

An HTML artboard contains `name`, `semanticSlot`, `width`, `height`, `html`, and optional `id`. Provide static local content and exact dimensions from the confirmed brief. `task create` returns `data.taskId` and `data.taskRevision`; `variant create` returns `data.id`; transaction commits and `artboard create` return `data.revision`. Read `task show` when a command does not return a revision. Never assume revision increments across mixed operations.

`transaction apply` uses versioned operations, for example `{ "type": "node.patch", "artboardId": "UUID", "nodeId": "UUID", "path": ["style", "color"], "value": "#333333" }`. Read the published versioned schema before constructing other operations. This CLI currently has no standalone binary-asset import operation: use existing task-local asset references, and report the limitation if the task needs a new binary import. Never invent a command or substitute direct file writes for an unsupported operation. On `REVISION_CONFLICT` or `STALE_TARGET`, read current minimal context and resolve the conflict; never silently force or retarget a write. On `PARTIAL_FAILURE`, inspect `error.details.results`; successes persist, retry only failures using the current revision.

`open` returns an IAB URL: open it in the current Codex conversation. It does not launch an external browser. Do not persist browser tokens or annotation bodies. Exports support PNG 1×/2×/3× and PDF, using the current task/artboard revisions.

## Workflow evidence

The installed `scripts/workflow.mjs` reads JSON stdin and returns a decision, never performing writes or interpreting natural language. It cannot authenticate conversation evidence: the agent must compare each quote and reference against the actual user messages. It is not a security boundary or a replacement for confirmation.

Use `schemaVersion:1`, `intent` (`design`, `implement`, or `coding`), and `request:{messageId,quote}` for the initiating user message. For design, add `contextInspected:true` after inspection and `missingAssets:[{purpose,selection,evidence:{messageId,quote}}]`. Each missing asset has one unique `purpose` and one `selection`; duplicates require clarification even when their selections agree. `selection` is exactly one of `network-search`, `imagegen`, `placeholder`; omit it when the user merely lists choices. Include every missing key asset. An empty array means no missing assets.

After CLI brief write and display, include `taskId` and `brief:{taskId,revision,written:true,shown:true}`. Add `confirmation:{taskId,briefRevision,evidence:{messageId,quote}}` only for explicit confirmation of that displayed revision. Use a freshly read revision, not “latest”. The result `generate` permits confirmed brief persistence and one initial variant plus all confirmed artboards; ongoing edits retain existing variants.

For implementation, set `intent:"implement"` only for an explicit apply/implement request. Include `target:{kind:"task"|"snapshot",id,namedByUser:true,resolved:true}` after resolving the user-named target through the CLI. Leave unresolved references out; never translate “刚才那个” or “latest” into an ID yourself. `applicationAuthorized:true` applies only to that named target and requested scope.

Decisions include `next`, `cliCalls`, `assetActions`, `applicationAuthorized`, and `canonicalWriteChannel:"cli"`. `cliCalls` describes the next permitted phase; it does not contain complete payloads. Supply payloads from actual context and the versioned schema. Only the current phase's actions are permitted; re-run after new evidence. Ordinary coding remains governed by the original coding request, outside this design helper.
