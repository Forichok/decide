---
name: visual
description: Use when the owner asks for /decide:visual or wants to accept a product change by looking at before and after captures and trying the changed task.
---

# decide:visual

Give each task one action the owner can judge independently, such as
“Find overdue tasks”. The page opens one task at a time. Put the most
telling capture first and describe the visible result in `afterText`.
Give short steps for repeating the action. Keep the overview for changes
that affect several tasks.

## Acceptance criteria from a tracker

Fetch the source issue with the available integration, including Trailby.
By default, put its permitted fields in the [issue catalogue](../decide/spec.md#tracker-issues)
at `spec.issues`. Give the visual task its own ID. Set `tasks[].issueRefs` to
the issue's local ID or a list of IDs. Top-level `issueRefs` cover the whole
round. Preserve the source criteria in `criteria` and keep your interpretation
under `agent`. Omit missing fields and keep a URL-only reference as a link.

Answer questions with `explain` and `issueRefs`. For new details include
`patch: {ops:[{upsertIssues:[{id,...fields}]}]}`. The evidence and revisions
stay fixed. Approval leaves the tracker untouched.

## Pick the revisions

Call `visual {project, compare: true}` with the absolute project path. The CLI equivalent is `node decide.mjs visual --compare --project <directory>`. Add `head` or `--head` to look at a different branch.

On the first project round, show the owner the proposed source branch and both commit IDs. Ask whether to remember automatic branch-start comparisons. Pass `baselinePolicy: "branch-start"` or `--baseline-policy branch-start` when they confirm. Each later work branch gets its own recorded starting commit. If the proposal is uncertain or the owner prefers another baseline, pass `base` or `--base` with their exact Before revision. A detached HEAD or missing branch creation history can require this choice.

Capture from the two commits in the proposal. Use their commit IDs as `base` and `head` if a ref could move between capture and opening. Re-preview a named ref if it moved. Save any local fixture or build state needed to reproduce the result.

## Capture a task

- Use the same viewport, theme, fixture and starting state on both revisions. Add a separate evidence pair for a phone or a different scenario.
- Match the action in both recordings. Set each clip's `cue` in seconds at that action. Use `unmatched` to name an action that exists on one side only and explain it in the task's `gap`.
- For a new or removed screen, look for the route the user had before or the one they can use now. If a capture is unavailable, include the side you can show and explain the gap. For an invisible change, set `manualOnly: true`, omit the captures and gap, and provide steps and an expected outcome. Approval requires an owner check. When a capture is missing, the owner may verify the task manually or explicitly accept the gap. The result records which they chose.
- Use disposable data for `scene`. Give the owner an HTTP or HTTPS URL they can open and steps they can follow if the URL is unavailable.

Place PNG, JPEG or WebP screenshots and WebM or MP4 recordings beside the spec or in a subdirectory. Use relative paths. For an inline MCP spec, capture paths start at the project root. Decide copies the captures into the round when it opens.

## Link decisions and controls

Reuse the stable `task` name. Use `history {project, task, stage: "screen"}`
for the active decision IDs. Set `blockedStep` only for a step that actually
has to wait. Each `outcomes` item links a `decision` ID to the `target` task
ID, `result`, `status` (`met`, `changed` or `open`), `check` and `version`
(the full captured head commit). An owner's manual check still matters.
An open recheck or a changed build leaves the condition unverified.

When the screenshot producer already knows the controls, add `elements` to
the appropriate `before` or `after` capture. For example, use
`[{name: "Publish", role: "button", x: 0.6, y: 0.8, w: 0.2, h: 0.1}]`.
Coordinates and sizes are fractions of the image. Include only static labels
and roles. Omit field values, selectors and URLs. A mark with no single match
keeps its position without guessing a control.

## Open a round

Use the `visual` MCP tool with `project` and `specPath`, or run `node decide.mjs visual settings.visual.json --project <directory>`. A task can have multiple evidence pairs. Each side can carry an image, a video or both.

```json
{
  "lang": "en",
  "title": "Settings sidebar",
  "summary": ["Settings now stays beside the list while you edit."],
  "tasks": [{
    "id": "open-settings",
    "title": "Open settings from the list",
    "beforeText": "Settings replaced the list.",
    "afterText": "Settings opens beside the list and keeps the same item selected.",
    "steps": ["Select the sample item.", "Open Settings."],
    "expected": "The sample item stays selected while the settings panel opens.",
    "scene": "http://127.0.0.1:4173/settings-fixture",
    "evidence": [{
      "id": "desktop",
      "label": "Open settings with an item selected",
      "viewport": "1440 × 900",
      "theme": "Light",
      "fixture": "Sample item",
      "state": "Item selected, settings closed",
      "before": { "image": "before.png", "video": "before.webm", "cue": 1.0 },
      "after": { "image": "after.png", "video": "after.webm", "cue": 0.8 }
    }]
  }]
}
```

Share the returned URL. Call `wait {project, round}` or run `node decide.mjs wait <round> --live --project <directory>`. Answer questions with `explain` using the returned `askId`, then wait again for the verdict. The owner records their manual check and can accept an evidence gap in the round.

## Recheck a remark

When `wait` returns a recheck, reproduce the marked step on the specified build.
Generate a disposable sample of the specified size (`words` or `characters`,
1 to 10,000) or use an empty field. Never copy a person's original input.
Screenshots and comments are saved as supplied. Use safe fixtures throughout.

Reply via `explain {project, round, question, askId, text, recheck: {build,
check, verdict}}`. Copy the full build from the request. Name the check and
report `pass`, `fail` or `inconclusive`. Only the owner can verify a pass.
A later build needs a new round. After collecting the verdict, use
`report {project, round, text, version, check}` to show what you did.

## Reopen after a return

Pass the returned round ID as `previous` or `--previous`. Add a `replies` entry for each open remark. Use its original ID as `ref` and name the current `task`. Include `evidence`, `side` and either `x` and `y` as fractions of the image or `time` in seconds if you have a replacement location. Use `text` to say what changed and how to check it, including where to look if the original control moved or disappeared. The round keeps the original capture and mark. Wait for the owner's recheck and verdict.

Keep the original `task` name. A reply can include `status` (`addressed`,
`open` or `deferred`). If the remark requested a recheck, run it against the
new build and include `recheck` with that build, check and verdict. Leave
unreproduced cases open.
