# Change one rule in a plan

Raise the publishing limit from 60 to 80 words. Keep the draft and the word
counter. The first revision in this exercise drops the draft rule on purpose.

## Try it locally

Run this from a checkout of decide with Node.js 20 or newer.

```sh
node scripts/demo-plan.mjs --lang en
```

Open the local link printed in the terminal. Try a 61-word note, edit the
limit to 80 and check the prediction again. Add the edit, confirm it and send
the round. On the next version, request the missing line back. Send that edit.
Check the third version, approve it and send your answer. Compare the file at
the printed path with the original. Only the number should have changed.

The scripted agent writes a disposable `plan.md`. It uses the real editor,
rounds, replies and delivery receipts. It needs no model or account. Ctrl+C
cleans up the temporary project. It also expires after an hour. Add `--compare`
to start at the missing line.

## Prepare a real plan

Offer a plan when several choices affect the result and the person accepting
the work needs to see them together. Keep a quick yes or no in chat. Check
the current decisions before you write the questions. Use one stable `task`
within the project across questions, Swipe, Review and Visual. Titles can change.

```sh
node decide.mjs history --task "Note editor" --stage choice
```

Use `idea`, `choice`, `code`, `screen` or `revision` for a suggestion about
what to open next. The owner can ask for a different format. Set `blockedStep`
only if you can name the step that is actually waiting on the answer.

Pass the following object as `spec` to `ask` along with the absolute `project`
path. For the CLI, save it as `notes.questions.json` and run
`node decide.mjs ask notes.questions.json --live` in the project.

```json
{
  "title": "Publishing rules",
  "task": "Note editor",
  "blockedStep": "Writing the publishing check",
  "questions": [{
    "id": "publish",
    "type": "plan",
    "title": "When can I publish a note?",
    "plan": {
      "text": "## Publishing\n- Allow notes up to 60 words.\n- Save drafts of any length.\n- Show a word count.",
      "example": {
        "label": "Note length",
        "unit": "words",
        "limit": 60,
        "anchor": "up to 60 words",
        "allowed": "Ready to publish.",
        "above": "Publishing is unavailable."
      }
    }
  }]
}
```

Use the exact Markdown, including whitespace and line endings, up to 64,000
UTF-16 code units. A numeric `example` is optional. It illustrates an inclusive
integer limit. Supply a unique `anchor` containing that number once to let the
owner edit the right occurrence and see the prediction as they type. Run a real
check separately.

## Read and apply an answer

Use `wait` until the final round arrives. Answer questions through `explain`.
Partial batches can update a brief. Wait for the owner's final agreement before
starting the work. Neither a draft nor a request to revise approves a plan.

- `planAction: "approve"` with `edits: []` approves the displayed version.
- `planAction: "revise"` returns edits. Each has an `id`, `quote` and
  `[start, end)` offsets in the original JavaScript string. An empty
  `replacement` requests deletion. With no `replacement`, respond to the
  `comment` and leave the quoted text alone unless the owner requested a change.
- A skipped or incomplete answer grants no approval.

The agent updates the project file. Read it again first. If the source differs
from the reviewed version, reconcile it with the owner. Never guess which
occurrence changed. Check `source.slice(start, end) === quote` for every edit
and apply non-overlapping replacements from the highest offset down.

Reopen with the same project, `task` and question `id`. Set `plan.text` to the
new source. Copy the previous round ID into `plan.previous`. Give one reply
per edit using its actual ID from `wait`. The following `plan` uses sample IDs.

```json
{
  "previous": "1-abcdef",
  "text": "## Publishing\n- Allow notes up to 80 words.\n- Save drafts of any length.\n- Show a word count.",
  "replies": [
    { "id": "limit", "status": "addressed", "detail": "Raised the limit to 80 words. Drafts still have no limit." }
  ]
}
```

Use `addressed`, `deferred` or `open`. Missing replies stay open. The server
loads the original text and edits from the earlier round. The comparison checks
literal text and highlights missing lines. Read the surrounding text to catch
a change of meaning. The owner decides whether to approve the new version.

## Follow one decision through the work

- **Journal.** Use the change action beside a current answer, or ask a `text`
  question with `amends` set to its exact `round/question` ID from history.
  Omit defaults and conditions. Earlier answers remain in history. Sibling
  answers stay active. Use `dependsOn` for a real dependency, either a local
  question ID or a full decision ID in this task. To change a plan, use
  `plan.previous`. To inspect old answers, add `--status all` to history
  without `--stage`.
- **Delivery.** Saving a round, collecting its final answer and sending a
  result are separate events. After collecting the final brief, report what
  happened. For example, `node decide.mjs report 1-abcdef --text "Restored the draft rule" --version "plan.md v3" --check "Compared all three rules"`.
  Use the actual ID, version and observation. The report is the agent's account.
- **Review.** For changes before a commit, name each file in
  `node decide.mjs outline --files src/note.js --files src/form.js --mixed src/form.js --json`.
  The server compares the selected files with HEAD. Copy `skeleton.workingTree`
  including its version. Omit base, head and previous. A mixed file appears in
  full. If the selection or contents change, check the new version before
  approval. See [the review guide](../skills/review/SKILL.md).
- **Evidence.** In Review or Visual, link a result to the original decision
  with `outcomes`. Use the exact `decision` ID, `result`, `status` (`met`,
  `open` or `changed`), `target`, `check` and `version`. In Review, use a
  chapter ID, its exact `focus.at` as `at`, a unique `checks[].command`
  with exit code zero and the full `snapshot.head` from outline. In Visual,
  use a task ID and the captured head revision. The owner still needs to
  check that task. Missing or stale evidence stays visible.
- **Visual.** If the capture tool has static element names, attach their
  roles and boxes. A recheck requests an artificial input by size, such as
  81 words. The agent runs the check on that build and reports it. Screenshots
  and remarks can contain personal data, so use disposable fixtures.
  See [the visual guide](../skills/visual/SKILL.md).

[Two identical limits](../examples/v3/plan-editor.questions.json) ·
[Инструкция на русском](plan-review.ru.md) ·
[Сравнение с привычным способом](plan-pilot.ru.md)
