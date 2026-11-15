# Run from the loaded Skill

Set `SKILL_ROOT` to the absolute directory containing the SKILL.md you actually loaded. Set `PROJECT_ROOT` to the absolute current target project. These are agent-resolved paths, not a request for the user to configure their project. Quote both paths, including spaces and non-ASCII characters.

```sh
node "$SKILL_ROOT/scripts/designcanvas.mjs" prepare --project "$PROJECT_ROOT" --json
node "$SKILL_ROOT/scripts/designcanvas.mjs" task create --project "$PROJECT_ROOT" --json --input - <<'JSON'
{"schemaVersion":1,"name":"Reading card"}
JSON
```

Inspect the returned task ID/revision. Read the brief template, persist `brief set` with the returned ID/current revision, and read `brief show`. Display that exact unconfirmed brief and revision as readable Markdown in this conversation. Review and edit it here, then wait for explicit confirmation of that displayed revision. Do not open an empty Studio for brief review or create a separate Markdown file unless requested. Missing key assets still require one explicit network-search, ImageGen, or labeled-placeholder choice.

After confirmation, persist `confirmed: true`, generate the confirmed artboards, and verify saved results with `artboard list`. Only then run `open --task <taskId> --json`. Studio opens automatically without another UI confirmation. If some artboards fail, open the verified saved successes and report the failures. If none saved, complete generation here. On `DESIGN_NOT_READY`, stay in conversation and complete review, confirmation, or generation; do not bypass through a direct/global CLI, browser navigation, or throwaway brief HTML. Existing artboards or canvas text/notes may reopen after brief edits; future-schema tasks may reopen read-only. Application edits still require an explicit implementation/application request naming the design task or snapshot.

Use the same loaded-script prefix for every command in the CLI contract. Run the separate evidence helper as `node "$SKILL_ROOT/scripts/workflow.mjs"` with the actual conversation evidence on stdin. It does not prepare a project or perform CLI writes.

The portable script verifies its fixed helper before importing it, verifies the full runtime and copies a complete immutable bundle into a private user cache. Ordinary preparation writes only canonical `.designcanvas/` project data; it does not install a project package, lockfile, AGENTS.md, design.md, Skill, or global npm link. A moved/copied complete Skill runs without an installer receipt and never searches another source checkout or global installation. Never fill in an incomplete installed payload from other locations.

Node.js >=22.12 and supported macOS 14+ are required. If Node is missing, install a supported Node then retry the same command. For a missing or damaged installed runtime, restore the complete Skill. For this source checkout, a developer runs `npm ci` and `npm run build` in the repository; never run those in the target project or build implicitly. If permissions fail, fix access to the loaded runtime, private user cache and target project, then retry. Opening Studio/live feedback/export also requires the Orca CLI; follow its actionable error and retry after Orca is available. Preparation itself opens no browser.

A runtime-version mismatch preserves the existing Studio service. `status`, `doctor` and explicit `stop` remain available through the same script. Inspect/report the mismatch and use explicit stop/reopen when requested; never stop or restart a user's Studio automatically.

For development, the canonical source is `skills/design`. A developer builds in the repository and runs `npm run link:skills` once to link that whole directory at `~/.agents/skills/design`. Start Pi in the target project with `pi --skill ~/.agents/skills/`. Direct `pi --skill /absolute/repository/root` also works through recursive discovery. The target needs no project Skill copy or link. Pi `/reload` refreshes prose/references and script paths. The next invocation adopts finite current source instructions/workflow bytes after verifying the sealed build; its bundle identity changes while execution identity stays unchanged. Changes to TypeScript/CLI/server/Studio require a successful repository build. `/reload` neither builds nor restarts a running service. Installed copies do not adopt source edits.

`init` and explicit `skill install/upgrade/unlink/link` remain compatibility/developer APIs. New installs/upgrades contain the complete runtime. Installer receipts live beside the exact bundle, never inside it. Unknown/customized/externally copied trees are not overwritten or claimed. An old four-file receipt is insufficient by itself: migration requires the exact known original file bytes or proven managed links; ambiguous trees return `UNSAFE_SKILL_PATH` and remain intact. A Claude alias failure is a partial outcome: the complete canonical install remains, and the alias must be repaired without replacing user files.
