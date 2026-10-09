# designcanvas-cli

The local agent interface for DesignCanvas. Build the development executable with
`npm run build --workspace designcanvas-cli`, then run `designcanvas-cli` through
the workspace's `node_modules/.bin` or `npm exec --offline -- designcanvas-cli`.
The executable is compiled ESM JavaScript and runs on Node.js >=22.12 without a
TypeScript loader. Packaging and installation of the managed `/design` skill are
completed by the release/skill workstreams.

Each command accepts `--input <file|->`, `--json`, and `--project <directory>`.
The project defaults to the working directory. Inputs are strict JSON objects with
`schemaVersion: 1`; extra fields are rejected. Without `--input`, an empty versioned
input is used, which is sufficient for `init` and `task list`.

| Command | Fields beyond `schemaVersion` |
| --- | --- |
| `init`, `task list` | none |
| `task create` | `name` |
| `task show`, `task delete`, `task restore` | `taskId` |
| `task rename` | `taskId`, `baseTaskRevision`, `name` |
| `brief show` | `taskId` |
| `brief set` | `taskId`, `baseTaskRevision`, `brief` (core BriefV1) |
| `variant list` | `taskId` |
| `variant create` | `taskId`, `baseTaskRevision`; optional `variantId`, `name`, `artboards` (canonical ArtboardDocumentV1[]) |
| `artboard list` | `taskId`; optional `variantId` |
| `artboard create` | `taskId`, `baseTaskRevision`, `variantId`, nonempty `artboards` array |
| `artboard replace` | `taskId`, `baseTaskRevision`, `artboard` with an existing ID |
| `artboard export-html` | `taskId`, `artboardId` |
| `context` | `taskId`, `artboardId`; optional `nodeId`, `taskRevision`, `artboardRevision` |
| `transaction apply` | core TransactionV1 fields: `taskId`, `baseTaskRevision`, `operations` |
| `snapshot create` | `taskId`, `baseTaskRevision`, `name` |
| `snapshot list` | `taskId` |
| `snapshot restore` | `taskId`, `baseTaskRevision`, `snapshotId` |
| `open` | `taskId` |
| `status`, `stop` | none |

Artboard creation/replacement accepts either the canonical core document or
`{ id?, name, semanticSlot, width, height, html }`. HTML is imported and sanitized
locally; missing IDs are allocated on creation. Replacement requires the existing
artboard ID. `export-html` returns sanitized HTML inside the JSON result as an
internal projection interface; it does not produce a standalone HTML export file.

With `--json`, stdout contains one compact JSON envelope followed by a newline.
Success is `{ schemaVersion: 1, ok: true, data }` with exit code 0. Failure is
`{ schemaVersion: 1, ok: false, error: { code, message, retryable, details? } }`
with exit code 1 and a concise diagnostic on stderr. Unexpected failures expose
neither stack traces nor internal error messages.

`artboard create` commits each item independently in input order. Its next item
uses only the revision returned by its own preceding successful commit; it never
silently adopts another writer's revision. Success returns
`data: { taskId, revision, results }`. Any failed item produces `PARTIAL_FAILURE`
with the same shape in `error.details`. Each result is a success/error envelope.
The batch revision is its last successful commit, or the supplied base when no
item committed. Item conflicts include the current canonical revision. Successful
artboards remain available even when other items fail validation, rendering, or
the 30-artboard task quota.

`context` returns just one requested artboard, or the requested node subtree with
node metadata, a small artboard identity/size summary, its immediate parent's
identity/type, and at most two adjacent sibling identity/type summaries. Supplied
revision expectations must match current state. `STALE_TARGET`, `NODE_NOT_FOUND`,
`ARTBOARD_NOT_FOUND`, and `AMBIGUOUS_TARGET` surface obsolete or unresolved targets;
no replacement target is guessed. Briefs, unrelated artboards, history, and
annotation bodies are never included in node context.

Node lookup follows only `pages[0].component` and its rendered `components`
descendants. Targets must use the projector's `attributes['data-dc-id']` and agree
with canonical node metadata; arbitrary object IDs and orphan metadata do not
identify a node. Node results omit unrelated component extension fields.

Variant creation returns the variant captured by its own committed transaction,
including its stable number and final artboard references. A subsequent snapshot
restore may remove that variant from current state without changing the creation
result. `transaction apply` includes optional `createdVariants` for transactions
that create variants; other transaction results retain their existing shape.
An absent command result becomes `INTERNAL_ERROR` instead of a success envelope
with missing `data`; explicit `null` remains a valid result.

The offline interface calls the shared core APIs and transaction engine. Brief
confirmation and authorization to generate designs remain the `/design` workflow's
responsibility; the CLI does not fetch assets, generate designs, or modify application
code.

`open --json` starts or reuses this project's loopback service and returns
`{ url }`. Pass the URL to Codex IAB; the CLI never launches an external browser.
The URL's token expires after 60 seconds and can be redeemed once. Redemption
sets an HttpOnly, SameSite=Strict cookie and redirects to a token-free Studio URL.
Browser sessions expire after eight hours and authorize only the opened task.
`GET /session` supplies the task identity and CSRF token; browser commands use
`POST /commands` with the exact server Origin and `X-CSRF-Token` header.

The service binds only `127.0.0.1` on an OS-assigned port. Runtime descriptors,
private CLI credentials, locks, and logs live under
`~/Library/Caches/DesignCanvas/runtime/<project-hash>/`; tests and callers may
override the root with `DESIGNCANVAS_RUNTIME_ROOT`. Logs contain command names,
durations, revisions, and error codes, with a 1 MiB active file and one rotated
file. A service exits after 30 minutes without authenticated activity; requests
in progress and connected SSE clients keep it active. `stop` uses authenticated
HTTP and never sends signals to a PID from a stale runtime file.

Commands automatically use a healthy service or fall back to the same offline
dispatcher. A connection lost after command dispatch is reported without an
automatic offline retry, because the commit may already have completed.
`GET /events?taskId=...` accepts `Last-Event-ID` or `afterRevision`: a stale or
missing revision receives a `manifest` event first, followed by `revision` events
containing only `{ taskId, revision, changedArtboards }`. Consumers should replace
their manifest on resync and fetch the requested artboard context as needed.
Projection routes regenerate from canonical objects; `/assets/<sha256>` exposes
only image/font references in the authorized task's sanitized projections.
