# Studio reference UI acceptance

This UI pass preserves the local transaction engine, CAS revisions, iframe sandbox/CSP, export contract and parent-only annotation ownership. Reference cache files remain ignored implementation references; none are runtime dependencies.

## Automated evidence

Task 3 evidence is recorded in the ignored `.superpowers/sdd/2026-10-23-studio-reference-ui/` workspace. The final task report records exact commands, counts and exit results.

| Gate | Result |
| --- | --- |
| Typecheck | Passed |
| Full unit suite | Baseline523 passed in63 files; note-bounds follow-up Studio69/69 |
| Build | Passed |
| Full browser suite | Baseline197 passed; note-bounds follow-up reference13/13 |
| License audit | Passed |
| CLI package dry run | 57 files |
| Reference-cache exclusion | 0 cache files,0 runtime references |

- The note-bounds follow-up measures every rendered, wrapped and rotated note in world coordinates. Initial overview and Fit all cover20-note stacks and long content; later canonical changes preserve the chosen view. No note quota or omission was added.
- Reference browser coverage: initial mixed-size overview fits once; chrome/title/header/note composition; screen-sized headers at34%/90%; focused board fits beside the300px dock; native select arrows preserve focus target; notes refresh from real brief transactions and disappear when assumptions are removed.
- States: unconfirmed empty task offers one centered Review brief action; the dialog reads existing data and never confirms or generates; generation stays disabled. Offline status remains readable. Future-schema Versions mutation buttons are disabled and canonical/projection bytes stay unchanged.
- Existing editing, prototype, export, annotation geometry, transaction conflict/recovery, quotas and packaging suites remain required.
- Required final gates: typecheck, full unit suite, build, full browser suite, license audit, CLI package dry run and explicit reference-cache exclusion.

## Reproduce the local synthetic demo

Build the packaged CLI first with `npm run build`. Supply a new empty temporary directory:

```sh
mkdir -p .superpowers/studio-demo
DEMO_ROOT="$(mktemp -d "$PWD/.superpowers/studio-demo/session.XXXXXX")"
DESIGNCANVAS_RUNTIME_ROOT="$DEMO_ROOT/runtime" node scripts/studio-reference-demo.mjs "$DEMO_ROOT"
```

The script requires an empty root and refuses existing projects. It uses packaged CLI commands for initialization, task creation, a test-only confirmed synthetic brief, a variant and three artboards. Its only output is JSON with `synthetic`, `projectRoot`, `taskId` and `taskPath`. It does not open a server/browser or print a one-time URL, token or cookie. All copy, color, typography and graphic shapes are local HTML/CSS fixtures; the widest board is800px, with720px/640px siblings.

For real Orca opening, keep the demo under the current tracked Orca worktree (as above) or an already opened folder context: Orca cannot select an arbitrary unregistered temporary directory. The script itself accepts any empty directory. Open the resulting task using the normal authenticated CLI/Orca workflow. Capture overview in dark at34%, then focus the first board, choose light and90%, and inspect the300px Properties dock. Also inspect the Play menu and both existing static preview modes. Keep browser session information out of logs.

## Human / platform gates

- Real Orca screenshots and side-by-side comparisons with grok1/2/3: **pending controller verification**. Automated screenshots are intermediate behavior-fixture evidence, not a claim of pixel identity.
- Minor follow-up tracked for final review: contain brief-dialog keyboard focus and restore its invoker; inherited build/expected-negative diagnostic noise remains deferred.
- Real active-conversation IAB annotation lifecycle: remains a separate release gate; synthetic adapter coverage does not establish it.
- Real Claude session: unavailable in this environment (`loggedIn=false`, `authMethod=none`, controller observation); no authentication attempt was made by this task.
- Intel hardware run and final native/Orca migration tasks remain outside this UI pass. Existing native contract tests do not substitute for hardware acceptance.

The design contents intentionally differ from the supplied reference. Compare the canvas hierarchy, spacing, label scale, colors, clean artboard content and optional panel behavior rather than claiming identical pixels.
