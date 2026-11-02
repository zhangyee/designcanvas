# DesignCanvas Development Rules

## Source of truth

- Product behavior is defined by `scratchpad/designcanvas-mvp-spec.md`.
- Technical architecture and internal interfaces are defined by `scratchpad/designcanvas-mvp-architecture.md`.
- If they conflict, product behavior follows the product spec and implementation details follow the architecture spec.
- Decisions within those two frozen documents may be made autonomously. Escalate only when a decision would change their scope, user-visible behavior, security boundary, or data-integrity guarantees.

## Workflow

- Use the approved base implementation plan at `docs/superpowers/plans/2026-10-09-designcanvas-mvp.md` and Orca migration plan at `docs/superpowers/plans/2026-10-22-orca-host-v1.md`, with the approved controller rulings in the task brief.
- Use test-driven development: write and observe a failing behavior test before production code, then implement the minimum change and run the full relevant suite.
- Use subagent-driven development with a fresh implementer and task-scoped reviewer for each plan task, followed by a whole-branch review.
- Keep implementation work on the `feature/designcanvas-mvp` worktree branch.
- Project-local worktrees must live under `<repo>/.codex/worktree/`; never create DesignCanvas worktrees under the user home directory.
- Keep `.superpowers/`, `.codex/`, `docs/superpowers/`, and `scratchpad/` out of Git.
- Do not merge, push, publish, or delete the worktree without explicit user authorization.

## Product and architecture constraints

- Target Node.js >=22.12; release jobs use Node 24 and npm >=11.5.1.
- Use npm workspaces and strict TypeScript. Only `designcanvas-cli` is public/published.
- Keep canonical task data in `.designcanvas/`; projections are derived and never a second writable source.
- Route all canonical writes through the core transaction engine. Never use last-write-wins.
- The localhost server binds only to `127.0.0.1` on a random port and enforces the token, session, Origin, and CSRF rules in the architecture spec.
- Preserve the local-first boundary: no cloud design backend, remote MCP, WebMCP, or Plugin Extension runtime dependency.
- Studio owns canvas comment bodies in the private revisioned comments sidecar; never include them in canonical manifests, snapshots, exports, logs or runtime descriptors. Orca owns real application-page annotations; native comment UI unification is deferred separately.
- Do not generate artboards before explicit brief confirmation.
- Do not modify a user's real application code before an explicit implementation/application request naming the design task or snapshot.
- Do not fetch or generate missing design assets until the user chooses network search, ImageGen, or a labeled placeholder.
- Maintain the exact MVP quotas, snapshot retention, trash retention, schema/version, export scale, and platform constraints from the two frozen specs.

## Quality gates

- Tests must assert observable behavior against real components wherever practical, not implementation text or mock existence.
- Keep stdout machine-clean for `--json`; diagnostics go to stderr.
- Security, atomicity, conflict, recovery, partial-failure, packaging, and real-Orca checks are release gates, not optional polish.
- Before claiming completion, run the full automated verification commands from the plan and report any unavailable hardware/Orca gate explicitly.

## Orca host migration

- Orca is the only browser host; Codex and Claude remain agent choices. Feature-detect browser capabilities and never print navigation URLs or tokens.
- Current supported target remains macOS 14+ arm64/x64; Windows/Linux are unproven. Preserve the built-in system filesystem/ACL bridge and core process identity; no compiled exporter or new OS adapter.
- Public CLI version is 0.2.0; canonical schemaVersion stays 1. The published CLI has zero external runtime/optional/peer npm dependencies. Keep the pinned PDF build dependency, bundle inventory and license evidence.
- Preserve source/version/tarball SHA binding, protected independent human receipts and the Apple Silicon/Intel Node 22.12/24 CI matrix. Never invent manual approval or unrun hardware evidence.
- Exact-artifact human release receipts require all 14 strict cases, including minimum macOS 14.x and authenticated Claude `/design`; missing or UNRUN acceptance blocks future Alpha, not development.
