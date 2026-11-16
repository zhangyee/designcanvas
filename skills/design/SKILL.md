---
name: design
description: Use when the user invokes /design, explicitly requests a DesignCanvas design, continues an existing design task, or requests implementation of a named DesignCanvas task or snapshot.
---

# DesignCanvas

Work in the user's local code project and Orca per-worktree browser. An ordinary frontend coding request, including one where a design draft is optional, stays in the coding workflow; offer design mode without creating a task or canvas.

Resolve `SKILL_ROOT` to the absolute directory containing **this loaded SKILL.md**, whether it is in the source checkout, a copied directory, or an installed Skill. Resolve references and scripts from that directory, independently of the target project's working directory. Read [first use](references/first-use.md), then run:

```sh
node "$SKILL_ROOT/scripts/designcanvas.mjs" prepare --project "$PROJECT_ROOT" --json
```

`PROJECT_ROOT` is the absolute current target project. You perform preparation automatically; the user does not initialize, install dependencies, copy/link a project Skill, or use a global CLI. Invoke every subsequent CLI command with `node "$SKILL_ROOT/scripts/designcanvas.mjs"` and the explicit target project. Pi discovers the stable name `design` via `/skill:design`; `/design` is the design intent convention, not a script-created native Pi command.

1. Inspect components, pages, tokens, themes, exact layout values, fonts, icons, images, copy and states; use runnable pages and supplied references to verify appearance. Preserve regions outside the requested change.
2. For each missing key asset, obtain one concrete user selection: network search, ImageGen, or a labeled placeholder describing its purpose. A list such as “自己上网找或生成” or “network or placeholder, either” is not a selection. Ask the user to pick one; never pick, fetch, or generate ahead of that answer. Keep acquired assets local to the task, importing through the CLI transaction contract.
3. For a new design request create a separate task through the CLI. Read [the brief template](references/brief-template.md), write a specific one-page brief with `brief set`, and read it with `brief show`. Display the actual brief as readable Markdown in this conversation, including its revision and all required brief fields. Keep review and edits here; do not open Studio to review an empty task. Wait for explicit confirmation of that exact displayed revision. Changes invalidate earlier confirmation. Only then set `confirmed: true` through the CLI and generate all listed artboards at their confirmed sizes, in one direction. Time pressure and “skip the brief” do not confirm an unseen brief. Do not create a separate Markdown file unless the user requests one.
4. Use the evidence check below before asset acquisition, generation, or design implementation. Treat unresolved evidence as a question for the user. The check is an aid to applying these rules, not a source of authorization.
5. Read [the CLI contract](references/cli-contract.md) before commands. All canonical writes go through the loaded script forwarding the stable CLI commands; never write `.designcanvas/` or derived projections directly. Verify that generation saved artboards with `artboard list`, then run `open --task <taskId> --json` to open Studio in the Orca per-worktree browser. No additional UI confirmation is needed. On partial failure, verify and open the saved successes, report the failed artboards, and retry only failures. If no artboard saved, finish generation in conversation before opening. Add variants only when requested; retain stable numbers. Rename an existing variant with `variant rename` at the current task revision; never delete and recreate it to change its name. Use real minimal copy, not filler.

`DESIGN_NOT_READY` means stay in this conversation and complete brief review, exact-revision confirmation, or generation. Do not bypass it through a direct/global CLI, raw browser navigation, or throwaway HTML that shows the brief. Reopening an existing task with saved artboards or canvas text/notes remains available, even after an unconfirmed brief edit. Future-schema tasks can reopen read-only.

For feedback, act only on the user's sent message. Read `view --task <taskId> --json` and `comments list --task <taskId> --json`, then minimal current node `context`; edit only the named artboard or nodes and report stale revision or missing-node conflicts instead of guessing targets. Resolve addressed comments with `comments resolve --task <taskId>` using the current comments revision. Save a snapshot before major changes. Studio owns and saves plain-text canvas comments in a private task sidecar, outside canonical manifests, snapshots, and exports. Element comments cover Studio canvas artboards; Orca owns annotations on real application pages. Read those application annotations through Orca. If the installed CLI does not yet expose `view` or `comments`, report that capability as unavailable; do not invent commands or persist feedback yourself.

Real application edits require an explicit implement/apply request in this conversation naming a particular design task or snapshot. Resolve that named target; “刚才那个” and “latest” do not identify a target among multiple tasks/snapshots. A design request alone never authorizes application writes. Implement the named design by reusing project components, tokens and architecture, preserving business behavior and untouched areas; retain the task and snapshots. Do not paste generated canvas HTML into the application.

## Evidence check

Run `node "$SKILL_ROOT/scripts/workflow.mjs"` with one JSON object on stdin, as described in [the CLI contract](references/cli-contract.md#workflow-evidence). Supply actual user-message references and verbatim quotes; identify explicit choices, never convert offered alternatives into a selection. Carry evidence in conversation or a temporary file outside canonical storage. Recheck after the brief or requested target changes.

Explicit installs/upgrades produce a complete portable Skill. Upgrade requires proven unchanged managed bytes; customized, unknown and externally copied trees are preserved. Keep project customization in `AGENTS.md`. Source prose/references/workflow edits load after Pi `/reload` or the next invocation; compiled runtime changes require a successful development build and an explicit stop if a live runtime is incompatible.
