# Studio reference UI acceptance

This UI pass preserves the local transaction engine, CAS revisions, iframe sandbox/CSP, export contract and parent-only annotation ownership. Reference cache files remain ignored implementation references; none are runtime dependencies.

## Automated evidence

Source parity evidence is recorded in the ignored `.superpowers/sdd/2026-10-23-studio-source-parity/` workspace. Task 4's report records exact commands, counts and exits on the final build.

| Gate | Result |
| --- | --- |
| Sequential Studio + CLI build | Passed, exit0 |
| Typecheck | Passed, exit0 |
| Full unit suite | 526 passed in63 files, exit0 |
| Full browser suite, prebuilt packaged assets | 243 passed, exit0 |
| License audit | Passed, exit0 |
| CLI package dry run | 57 files, exit0 |
| Installed package verification | Passed, exit0; offline install, smoke and universal native checks |
| Reference-cache exclusion | 0 tracked private files,0 packaged cache files,0 runtime references |

The stable production sequence runs full units first, then `NODE_ENV=production npm run build`, typecheck, the full browser suite with `DESIGNCANVAS_TEST_PREBUILT=1`, and license/package checks. Unit globalSetup rebuilds under `NODE_ENV=test`; the explicit production build afterward prevents those test assets becoming the final artifact. Fix-round1 evidence records matching generated SHA256 maps after the production build and every subsequent gate.

- Viewport coverage includes world-space grid, source wheel/trackpad classification, restored UI view, multiple sections, note bounds, and canonical refresh preserving the chosen view. Physical trackpad and Safari acceptance remain separate.
- Ordinary board selection opens the editor dock. Focus is a separate body-level preview overlay with a passive projection; the single editor stays mounted and inert below it. Closing restores the same overview view, selection and dock. Focus navigation never activates peer editors or writes canonical data.
- The 300px Properties/Code/Tweaks dock uses one nested board/layer hierarchy. Containers start collapsed, canvas-selected descendants reveal their ancestors, including after external reparenting that retains selected IDs; unrelated style refresh preserves manual disclosure, and row visibility/lock actions use canonical transactions and Undo. Grouping, Shift selection, clipboard and advanced actions remain reachable.
- Background, radius and inherited text styles display current effective values from the proven active editor. These DOM reads never write canonical data. Invalid/rejected edits and external refresh cancel drafts; clearing an override reveals the current stylesheet value. Rapid selection, property edits and external refresh are exercised against real components without changing transaction guards.
- Selected editing retains task/Select/Hand on the left and Play/panel/percentage controls on the right. Undo/Redo/Export are in the task menu. The percent trigger announces its current value. Native controls follow the shell theme; iframe elements reset color-scheme without recoloring authored content.
- Code remains escaped read-only projection HTML. Tweaks retains existing advanced layout and transforms. Unsupported Print/Paper/Layout-guide controls are omitted.
- Existing security, ownership, prototype, export, conflict/recovery, quotas and packaging tests remain required. Injected HTTP 503 and offline diagnostics are expected negative-test output. Inherited large-bundle and managed-skill URL build warnings are recorded separately.

## Reproduce the local synthetic demo

Build the packaged CLI first with `npm run build`. Supply a new empty temporary directory:

```sh
mkdir -p .superpowers/studio-demo
DEMO_ROOT="$(mktemp -d "$PWD/.superpowers/studio-demo/session.XXXXXX")"
DESIGNCANVAS_RUNTIME_ROOT="$DEMO_ROOT/runtime" node scripts/studio-reference-demo.mjs "$DEMO_ROOT"
```

The script requires an empty root and refuses existing projects. It uses packaged CLI commands for initialization, task creation, a test-only confirmed synthetic brief, a variant and three artboards. Its only output is JSON with `synthetic`, `projectRoot`, `taskId` and `taskPath`. It does not open a server/browser or print a one-time URL, token or cookie. All copy, color, typography and graphic shapes are local HTML/CSS fixtures; the widest board is800px, with720px/640px siblings.

For real Orca opening, keep the demo under the current tracked Orca worktree (as above) or an already opened folder context: Orca cannot select an arbitrary unregistered temporary directory. The script itself accepts any empty directory. Open the resulting task using the normal authenticated CLI/Orca workflow. Capture overview in dark at34%, then select the first board for ordinary editing, choose light and90%, and inspect the300px Properties dock. Separately open Focus and verify its overlay, navigation and return to the retained overview. Also inspect the Play menu and both existing static preview modes. Keep browser session information out of logs.

## Human / platform gates

- Real Orca screenshots and side-by-side comparisons with grok1/2/3: **pending controller verification**. Automated screenshots are intermediate behavior-fixture evidence, not a claim of pixel identity.
- Headless styled synthetic captures cover34% overview,90% ordinary Light editing, Dark Play menu and Focus; side-by-side grok1/2/3 comparisons are in the ignored evidence workspace. Focus is compared with the supplied full JSX overlay structure because grok2 depicts ordinary editing. User visual acceptance remains pending.
- Brief-dialog focus containment and invoker restoration are covered by the existing click/Escape browser regressions; the prior checklist follow-up is resolved.
- Real active-conversation IAB annotation lifecycle: remains a separate release gate; synthetic adapter coverage does not establish it.
- Real Claude session: unavailable in this environment (`loggedIn=false`, `authMethod=none`, controller observation); no authentication attempt was made by this task.
- Intel hardware run and final native/Orca migration tasks remain outside this UI pass. Existing native contract tests do not substitute for hardware acceptance.

The design contents intentionally differ from the supplied reference. Compare the canvas hierarchy, spacing, label scale, colors, clean artboard content and optional panel behavior rather than claiming identical pixels.
