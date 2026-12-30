# One-page brief

Prepare the following JSON as `brief` in `brief set`; all fields are required except `target.device`. Use concrete project findings and keep the displayed summary to one page.

```json
{
  "schemaVersion": 1,
  "goal": "Make the existing checkout order summary easier to scan",
  "audience": "Returning customers",
  "designType": "Web checkout refinement",
  "target": { "width": 1440, "height": 900, "device": "Desktop" },
  "artboards": [{ "name": "Checkout", "semanticSlot": "checkout", "width": 1440, "height": 900 }],
  "designSystem": ["Existing project tokens, components and exact spacing"],
  "assets": ["Existing local logo"],
  "preserve": ["Navigation, checkout behavior, copy and all unrequested regions"],
  "mayChange": ["Order summary hierarchy"],
  "contentAssumptions": ["One representative order using project copy"],
  "navigation": [],
  "missingAssets": [],
  "confirmed": false
}
```

`navigation` contains `{ "from": "semantic-slot", "to": "semantic-slot" }` simple page links. Describe complex behavior using static state artboards. Include every required page/state and its actual target dimensions (maximum 30 artboards).

In the displayed brief, group artboards by feature or flow. Within each group, list the main screen before its related steps and states. Use those group names as `canvasGroup` in the HTML artboard input.

`missingAssets` contains `{ "purpose": "Hero image", "handling": "pending" }` until the user chooses exactly one of `network-search`, `imagegen`, or `placeholder`. A placeholder must describe its intended content/purpose in the design. Existing local assets need no network permission. Import acquired assets into the local task using CLI operations; do not embed remote URLs.

Call `brief set` with `confirmed:false` and the intended `designScope`, then `brief show` with `includeVersion:true`. Present the returned brief under `version.version`. Record its task ID and `version.reviewId`, then wait for explicit confirmation. If the brief changes, repeat write, show, and confirmation. Edits for the same delivery keep the target version and receive a fresh review ID. Save `confirmed:true` with the review ID only after the user confirms that content.
