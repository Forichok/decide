# decide

A local MCP plugin for **Claude Code** and **OpenAI Codex**. Swipe through
your agent’s questions, compare live mockups and send your choices back
in one brief.

[Try the demo](https://forichok.github.io/decide/#demo) · [Install](#install) · [Screens](#screens) · [Commands](#commands) · [Changelog](CHANGELOG.md) · [Русский](README.ru.md)

<p>
<a href="https://forichok.github.io/decide/reels/start.html?lang=en"><picture>
  <source media="(prefers-reduced-motion: no-preference)" type="image/webp" srcset="https://forichok.github.io/decide/media/decide-en.webp">
  <img src="https://forichok.github.io/decide/media/decide-en.jpg" width="1200" alt="One swipe sends your menu design back to Codex. Watch the 24-second decide demo.">
</picture></a>
</p>

[Try the pizzeria demo](https://forichok.github.io/decide/reels/start.html?lang=en&demo=1) · Choose a menu design, try a button color and flag the extra $4 on a pickup order. Download the site you just customized. The demo runs without installing anything or calling a model.

## Install

Requires Node.js 20 or newer.

### In the Claude Code chat

```text
/plugin install decide --marketplace Forichok/decide
```

On Claude Code versions before 2.1.275, use these two commands.

```text
/plugin marketplace add Forichok/decide
/plugin install decide@forichok
```

### In your terminal for Codex

```bash
codex plugin marketplace add Forichok/decide
codex plugin add decide@forichok
```

### Your first round

Start a new agent session and paste this prompt into the chat.

```text
Use decide in Swipe mode to ask me three questions about a focus timer. Show two options per question and wait for my brief before writing code.
```

Choose with the arrow keys or swipe the cards. Check the brief before
sending it to your agent.

From a checkout, run `node decide.mjs --demo` to open the full feature tour
without installing the plugin. Screenshots of running pages use a local
Chrome, Chromium, Edge or Brave if there is one.

### Automatic updates

**Codex Desktop** checks Git marketplaces at startup. To opt in explicitly,
add [`auto_update = true`](https://github.com/openai/codex/blob/rust-v0.180.0-alpha.5.1/codex-rs/config/src/types.rs#L1362-L1366)
under the existing `[marketplaces.forichok]` heading in `~/.codex/config.toml`.
If Codex was open when an update shipped, restart the app to check for it.

**Claude Code** needs a one-time opt-in. Open `/plugin` → **Marketplaces** →
**forichok** and turn on [Auto-update](https://code.claude.com/docs/en/plugins/install#turn-auto-update-on-or-off-for-a-marketplace).
After the download, run `/reload-plugins` to use the update in your current session.

The install commands above follow `master`, so a change can arrive before
the GitHub release. If you pinned a tag, you stay on that version.
Once the updated plugin loads, the same round link opens your saved answers.
If a code review asks for access to full files again, ask the agent to
reopen that review with `node decide.mjs open <round>`.

## The problem

You ask the agent to build a screen. Before it starts, it posts six numbered
questions with options a–c, two of them about things you've never heard of.
You reply "1b, 2 — what's a flag? 3 idk, 4 all of them?". The agent guesses
the rest. It couldn't show you the three layouts it had in mind, and it can't
tell which of your answers were real and which were "sure, whatever".

decide moves that exchange to a page built for it.

|                                | Answering in chat                           | Answering in decide                                                          |
| ------------------------------ | ------------------------------------------- | ---------------------------------------------------------------------------- |
| Six questions at once          | A numbered wall; you reply "1b, 2 yes, 3 ?" | One card per question, one click each, or the digits 1–9                     |
| Seeing what you choose         | Text descriptions                           | Screenshots, clickable HTML mockups, before/after sliders, video, diffs, tables, charts |
| "What does this mean?"         | A new message, and the other answers wait   | Ask under the question; the agent answers right there while you go on       |
| Questions you don't care about | The agent guesses                           | The recommendation or no answer, you choose; it knows you didn't pick it     |
| Next week                      | Scroll up and hope                          | Every decision is kept per project, and the agent checks before asking again |

Claude Code's built-in question picker (`AskUserQuestion`) is fine for one
quick choice: it takes up to four questions with two to four options each.
decide is for the rounds that need more than that.

## When to use it

- You're about to start a feature and the agent has a list of questions for
  you.
- The choice is visual: two layouts, three card designs, before and after.
- Something is hard to undo, like a migration, a public API or pricing, and
  you want the agent's reasoning next to every option.
- The request is still vague, and the agent should interview you before it
  writes code. For a short interview, `/decide <topic>`; for a thorough one
  with dozens of small questions, `/decide:swipe`.

Keep a single yes/no in chat.

## Edit a plan

Raise the publishing limit from 60 to 80 words. Will a 61-word note go
through? Try the example, select the limit and send your edit. When the
agent sends back a new version, check whether you can still save a long
draft. The comparison shows the missing line and lets you ask for it back.

Run `node scripts/demo-plan.mjs --lang en` from a checkout. A scripted
agent updates a temporary Markdown file. The editor, replies and receipts
use the local server. [Try the walkthrough](docs/plan-review.md).

## Read issues from any tracker

Ask your agent to “show me the MCP issues in JD”. It reads the trackers it
can access, including Trailby, Jira, GitHub Issues, GitLab, Linear, YouTrack
and internal systems. You can read the whole collection without voting.

Press `/` to search titles, descriptions and comments. Use `↑` and `↓` to
move between issues. Follow a blocker across trackers, then press `Esc` to
return to your place. Switch to the table to group the list by assignee or
compare priorities. Ask the agent for a missing discussion from the issue itself.

For a planning pass, ask “Which ones should we take this week?” Swipe opens
each issue in Focus. Read the next step, open the discussion or check a linked
pull request. Press `←` for **Later**, `→` for **Plan** or `Enter` to write your
own next step. Open the brief to see your decisions so far.

The same issue can appear in a question, an option or a reply. Review and
Visual show its acceptance criteria alongside the code or captures.

Try all five pages with `node scripts/demo-issues.mjs` from a checkout with
Node and Git. Open the printed local URLs. All [24 issues](examples/issues.questions.json)
are fictional. The demo runs without tracker credentials or a listening agent.
Press `Ctrl+C` to stop it.

```json
{
  "title": "MCP in JD",
  "browse": true,
  "issues": [
    { "tracker": "Jira", "key": "JD-4488", "title": "Avoid duplicate writes",
      "relations": [{ "kind": "blockedBy", "ref": "TB-14" }] },
    { "tracker": "Trailby", "key": "TB-14", "title": "Keep the call ID on reconnect" }
  ]
}
```

The [issue format](skills/decide/spec.md#tracker-issues) is the same in MCP
and the CLI. The page reads a local copy. Only a click opens a tracker link.
Changes in decide leave the source issues untouched. An exported collection
includes all supplied issues, comments and embedded images, so check the
recipients' access before sharing it.

## How

<img src="docs/demo.gif" alt="A round opens as a page, the user picks options, asks the agent about one of them and gets a reply on the page, presses Done, and the agent gets the exact answers" width="100%">

1. Type `/decide` in Claude Code or `$decide` in Codex. Most of the time you
   don't have to: the agent opens decide on its own when a task has open
   choices.
2. Click an option or press `1`–`9`. **Compare** puts two options side by
   side. You can switch either one and choose directly from the comparison.
3. For an explanation, select the words you mean and click **?** beside
   the question. With a live agent you can ask for an example, compare
   tradeoffs or type your own question. Otherwise the request goes with
   your answers.
4. Press `/` or click the progress counter to find a question, note or reply.
   Filter by open questions, important decisions or conversations.
5. Press **Done** to check your answers before sending them.

https://github.com/user-attachments/assets/00b0ef15-06af-41a0-9ac2-9587f890b694

## Code review

Ask your agent for `/decide:review` to read a change by chapter, leave
line comments and give a verdict. Before a commit, ask for a snapshot of
the files for this task. You can include more changed files on the page.
If a file contains work from several tasks, review the whole file.

Open a decision to see the relevant lines and the check for this version.
Unverified results stay visible. On large or risky changes, independent
reviewers run before the page opens. Choose when they run and who reviews
in [Settings](#settings).

Press `N` to jump to the next item. The page starts with blocking findings,
then takes you through replies, decisions, other findings, risks and unread
chapters. You can open the checks and the full report at any point. The
verdict button opens a confirmation where you can choose any of the three
verdicts.

For a follow-up between commits, you see only what changed since the return
and its reply to each of your comments. Mark each reply Accepted or Not fixed
in the overview or at the changed line.

## Visual acceptance

Ask your agent for `/decide:visual` to compare what a product change looked
like before and after. Each task shows the captures and steps to repeat it.
Switch between side by side and a draggable divider for screenshots, or play
the two recordings in sync. Mark a spot on a screenshot or a moment in a
recording. You can request a recheck from the mark with a synthetic sample,
such as a note of 81 words. The agent reports what happened on that build.
You decide whether to confirm it.

Use `←` and `→` to move between tasks. Press `B` to flip between the two
screenshots or `M` to mark a spot. Drag to outline a region. The four keys
`1`–`4` let you accept, reject, set a condition or defer the current task.
You give the overall verdict separately.

On the first round, choose whether to compare automatically with the commit
where each work branch started. Choose a different Before revision whenever
you need one. See the [visual round author guide](skills/visual/SKILL.md).

## Settings

Open the gear next to the theme button on any page. Back returns to the round
or page you left. Choose **Everywhere** or **In this project** at the top.
Changing an option reveals its Save button. Switching scopes keeps your draft,
and a failed save keeps it available for retry.

Choose how much to ask everywhere, then give a project its own choice if needed.
“Same as everywhere” clears that project’s override. Global choices live in
`<DECIDE_HOME>/settings.json` (`~/.decide/settings.json` by default); the project’s
`<dataDir>/settings.json` holds its overrides. Existing project files keep their
meaning. Missing values use the built-in defaults. Rules made from answers
belong to the project and stay in its `rules.json`.

Reviewer settings follow the same scopes. A project inherits or replaces the
whole reviewer block, including the ordered role list. The default is to review
large or risky changes, with 200 changed lines counting as large. The three
starting roles check bugs, security and data, and what the checks prove. Open
**Review threshold and team** to change the size threshold or edit the roles.
You can add, remove or reorder up to eight roles. An empty model means the agent’s default. A model the agent cannot start
causes that role to be skipped and named in the review overview.

Agents can read the effective choices, their sources and rules with
`decide rules --project /path/to/project`; add `--json` for machine-readable
output. The MCP `rules` tool accepts `json: true` for the same output.

Theme is saved in this browser only: light, dark or as the system. The gear page
and the top-bar theme button change the same preference. Language is not saved:
`?lang=en` or `?lang=ru` overrides the browser’s language for page controls;
questions keep the language in which they were written.

## Screens

The page follows your system theme and your browser's language (English or
Russian).

<table>
<tr>
<td width="50%" valign="top">
<b>Options with a recommendation.</b> Each one has pros, cons and metrics.
The agent marks its pick and says why.
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/screens/options-dark.webp">
  <img src="docs/screens/options-light.webp" alt="A question with three options, the recommended one highlighted with its reason, pros, cons and metrics">
</picture>
</td>
<td width="50%" valign="top">
<b>Mockups side by side.</b> Click a picture to open it full size.
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/screens/compare-dark.webp">
  <img src="docs/screens/compare-light.webp" alt="Three home screen mockups compared in columns">
</picture>
</td>
</tr>
<tr>
<td width="50%" valign="top">
<b>Live mockups.</b> The agent's HTML runs in a sandboxed frame, so you can
click around before you approve it.
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/screens/preview-dark.webp">
  <img src="docs/screens/preview-light.webp" alt="A live HTML mockup of a task card with approve, reject and approve-with-changes options">
</picture>
</td>
<td width="50%" valign="top">
<b>Diagrams.</b> A mermaid chart shows where each option leads.
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/screens/diagram-dark.webp">
  <img src="docs/screens/diagram-light.webp" alt="A rollout question with a flowchart of the three ways to release">
</picture>
</td>
</tr>
<tr>
<td width="50%" valign="top">
<b>Ask under the question.</b> The agent's answer lands right below yours.
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/screens/ask-dark.webp">
  <img src="docs/screens/ask-light.webp" alt="The user asks whether reminders need a server, and the agent's reply appears under the question">
</picture>
</td>
<td width="50%" valign="top">
<b>Check before sending.</b> Unanswered questions are highlighted. The agent
takes its recommendation there or leaves them open, or you go back and fill them
in.
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/screens/review-dark.webp">
  <img src="docs/screens/review-light.webp" alt="The review dialog listing every answer, with unanswered questions highlighted and a choice of what the agent does with them">
</picture>
</td>
</tr>
</table>

## What the agent gets

One line per question, plus a JSON file with every detail. Each line says
whether the answer was yours or the agent's own recommendation, so it knows
what you actually decided.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/screens/done-dark.webp">
  <img src="docs/screens/done-light.webp" alt="The done screen: the agent has your answers, the tab closes in 4 seconds, and the digest the agent receives" width="600">
</picture>

Follow-up rounds open in the same tab. The page also shows whether the agent
is still listening: if it stepped away, your answers are saved and the page
gives you a one-line message to send it.

## Swipe interview

`/decide:swipe <task>` is for the start of a bigger piece of work, when the
agent needs many small answers rather than a few big ones. Every card is one
plain question with two answers, and you go through them with the keyboard:

| Key         | Does                                   |
| ----------- | -------------------------------------- |
| `←` / `→`   | Picks the left or the right answer     |
| `↑`         | Skips the card                         |
| `↓`         | Opens the question box for this card   |
| `Enter`     | Opens a box for your own answer        |
| `Backspace` | Takes the last answer back             |
| `Esc`       | Opens the finish dialog                |

Use **?** beside a card to ask for an explanation. Open **Answers** to
revise an earlier choice, even at the end of the deck. Cancel to keep
the original answer. Your place in the deck stays the same.

To the left of the deck the agent keeps a brief: the goal, then decisions,
risks, conflicts and open questions. The bar on top shows how well the agent
thinks it understands what you want.

When neither answer fits, press `Enter` or click "Neither — my own answer"
under the two sides, and type what you want. The agent gets your words with
the next batch.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/screens/swipe-own-dark.webp">
  <img src="docs/screens/swipe-own-light.webp" alt="A card asking who the first version is for, with the user's own answer typed under the two sides: 'Both: one person now, sharing later without a rewrite'">
</picture>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/screens/swipe-dark.webp">
  <img src="docs/screens/swipe-light.webp" alt="A swipe card asking which home screen to build, with a list and a board mockup as the two answers; on the left, the brief with three decisions, one risk and one open question">
</picture>

The agent reads your answers in batches of a few while you keep going. After
each batch it rewrites the brief and changes the deck: it drops cards your
answers made moot, rewrites unclear ones and adds follow-ups. A follow-up
goes right behind the card you're on and says which answer brought it up.
The card in front of you never changes under your hands, and answers the
agent hasn't read yet show in the brief as "Not in the brief yet".

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/screens/swipe-followup-dark.webp">
  <img src="docs/screens/swipe-followup-light.webp" alt="A follow-up card, 'Because you answered: Yes, sync later', asks which edit wins when a task changes on two phones offline; the last answer waits in the brief under 'Not in the brief yet'">
</picture>

### What a card can show

Besides screenshots, mockups, diagrams and code, a card can carry the kinds
below. The agent puts one thing on the card, or one version on each side.
The same kinds work in `/decide` rounds: on questions, on options and in the
agent's replies.

<table>
<tr>
<td width="50%" valign="top">
<b>Before and after.</b> Drag the divider across today's screen and the new one.
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/screens/swipe-compare-dark.webp">
  <img src="docs/screens/swipe-compare-light.webp" alt="A card asking whether to ship the new pricing page, with today's page and the redesign under one draggable divider">
</picture>
</td>
<td width="50%" valign="top">
<b>Video.</b> Short clips loop muted, so you see an animation or a gesture without pressing play.
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/screens/swipe-video-dark.webp">
  <img src="docs/screens/swipe-video-light.webp" alt="A card asking whether to teach the swipe gesture with a clip, showing the clip above the two answers">
</picture>
</td>
</tr>
<tr>
<td width="50%" valign="top">
<b>A mockup on each side.</b> Each side's HTML mockup is laid out at phone width and scaled into its tile. The corner button opens it full size.
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/screens/swipe-previews-dark.webp">
  <img src="docs/screens/swipe-previews-light.webp" alt="A card asking how dense the task list should be, with a compact and a roomy list mockup as the two answers">
</picture>
</td>
<td width="50%" valign="top">
<b>Diff.</b> Two versions of code side by side, changed lines paired and the changed part marked. Phones get a unified view.
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/screens/swipe-diff-dark.webp">
  <img src="docs/screens/swipe-diff-light.webp" alt="A card asking whether to ship a new date parser, with a side-by-side diff of the old and new parse.js">
</picture>
</td>
</tr>
<tr>
<td width="50%" valign="top">
<b>Facts and charts.</b> Markdown with a table and a quote under the question, and a chart on each side. Both charts use one scale.
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/screens/swipe-chart-body-dark.webp">
  <img src="docs/screens/swipe-chart-body-light.webp" alt="A card asking whether to price Pro at $8 or $12, with a table of test results, a quote, and a revenue bar chart on each side">
</picture>
</td>
<td width="50%" valign="top">
<b>Line charts.</b> For a trend over time; each line is labelled at its end.
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/screens/swipe-line-dark.webp">
  <img src="docs/screens/swipe-line-light.webp" alt="A card asking whether to send the digest daily or weekly, with a line chart of opens per 100 emails for both">
</picture>
</td>
</tr>
<tr>
<td width="50%" valign="top">
<b>Tables.</b> For a few facts per answer, such as plan limits.
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/screens/swipe-table-dark.webp">
  <img src="docs/screens/swipe-table-light.webp" alt="A card asking which free plan to offer, with a table of limits on each side">
</picture>
</td>
<td width="50%" valign="top">
<b>Dig deeper.</b> At the end, leave a note and ask for a stricter round. The agent comes back with harder questions about what is still open, starting with your note.
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/screens/swipe-deeper-dark.webp">
  <img src="docs/screens/swipe-deeper-light.webp" alt="The end of the deck: the agent has no more questions, a note asking to dig into offline sync, and the Dig deeper and Finish buttons">
</picture>
</td>
</tr>
</table>

Click any chart, table, diff or mockup to open it large; `Esc` closes it.
Pictures and mockups for the next two cards load ahead, so the deck doesn't
stall on a heavy card.

When the deck runs low, the agent adds more or tells you it has enough. You
can then finish, or press Dig deeper with a note on what still feels thin.
On finish the agent shows you the brief in chat, with your note in it, and
asks whether to start. The decisions go into the project journal, so
`/decide history` finds them later.

## Asking someone else

Sometimes the answer belongs to a person who isn't at your machine: a
designer, a client, the rest of the team. Ask the agent to export the round.
You get one `.html` file with the page, the pictures and the mockups inside
it. Whoever opens it answers from disk in any browser, with nothing to
install and no server. Done asks for their name and saves an
`*.answers.json`, which they send back.

Hand those files to the agent and it imports them. One file settles the
round as if it was answered here. Several files settle nothing: the agent
gets each person's answers side by side and a list of the questions where
they disagree, and asks you how to resolve them.

Diagrams work offline. File attachments, live questions and changes to
earlier decisions need the local server.

## Decisions over time

Every answered round goes into the project's journal. The journal page
(the clock button in the header, or "Open the journal" on the idle screen)
lists them with search and filters by kind and status.

Change one answer directly from the journal. The other answers stay in
force. The journal keeps the original and links it to its replacement.
When a question explicitly depends on the changed answer, you can see
which decision to revisit. For a plan, ask the agent for a new version.

The inbox puts questions that block a step first. After sending a round
you can see when the server saved it, when the agent picked up the final
answer and what the agent reported back.

To keep a decision in the repository, ask for an ADR. The agent writes
`docs/decisions/NNNN-title.md` with context, options, the decision and its
consequences. Superseding the decision later updates its status there too.

## Commands

In Claude Code the command is `/decide`; in Codex it's `$decide`. If another
command in your setup already uses `/decide`, type the full `/decide:decide`.

| Type                       | What happens                                            |
| -------------------------- | ------------------------------------------------------- |
| `/decide`                  | The agent collects the open choices of the current task |
| `/decide <topic>`          | A short interview about the topic before work starts    |
| `/decide demo`             | The feature tour                                        |
| `/decide history`          | What was already decided in this project                |
| `/decide x.questions.json` | Runs a spec you or the agent wrote                      |
| `/decide:swipe <task>`     | A thorough interview: many two-answer cards, arrow keys |
| `/decide:review`           | Review local files or a commit range by chapter          |
| `/decide:visual`           | A before and after round for a product change            |

`/decide:swipe` also takes a path to a deck JSON, or nothing to interview
you about the current task. See [Swipe interview](#swipe-interview).

## How it works

“Write to the agent” in the top bar opens a conversation about the whole
round in questions, swipe, code review and visual acceptance. Messages are saved even when
the agent is away. Replies can include visuals and a two-button question;
the conversation stays in the answers file and final digest. In reviews,
requested code changes go into the working tree for the next round; the
open page keeps the version under review.

The plugin ships an MCP server with these tools: `ask` opens a round,
`swipe` opens a card interview, `wait` blocks until you answer or ask
something, `push` updates the deck and brief of a card interview, `explain`
puts the agent's answer on the page, `screenshot` captures a running page or
a simulator, `history` searches past decisions, `supersede` retires a
whole round, `adr` writes one into the repo, `export` and `import`
carry a round to someone else and back, `lint` checks a spec without opening a
page, `outline` lists a review snapshot with line numbers and a spec skeleton,
`patch` changes an open round, `review` opens a code review, `visual` opens a
visual acceptance round, `report` records the result for the owner, and
`stop` stops the server. Agents without MCP can run the same
engine as a CLI (`node decide.mjs --help`).

One server serves every project's page on 127.0.0.1:47474. It starts on
demand and stops after 30 idle minutes. Rounds, the decision journal and
screenshots live in `~/.decide/projects/<project>/` (set `DECIDE_HOME` to
move them; another home gets a server and port of its own). There are no dependencies, no build step and no telemetry.

The agent's guides are [skills/decide/SKILL.md](skills/decide/SKILL.md) and
[skills/swipe/SKILL.md](skills/swipe/SKILL.md), and
the full spec and answers format is in
[skills/decide/spec.md](skills/decide/spec.md). The smallest round looks like
this:

```json
{
  "questions": [
    {
      "id": "db",
      "title": "Which database do we use?",
      "options": [
        { "id": "pg", "label": "Postgres", "recommended": "we already run it" },
        { "id": "sqlite", "label": "SQLite" }
      ]
    }
  ]
}
```

## Security

The server listens on 127.0.0.1 only, rejects requests with a foreign `Host`
header and any `Origin` that is not its own, and takes a change only from the
page (its own `Origin`) or from a holder of the token in `daemon.json`. The page
runs under a Content-Security-Policy with no inline code and no CDN. Mockups and
HTML blocks run in a sandboxed frame of their own, with no access to the page
and no network beyond the server. A mockup's folder serves web files only,
never dotfiles. `~/.decide` is readable by you alone, and the server refuses to
start in a home that others can write to. Screenshots take http(s) URLs only.

## FAQ

**Does anything leave my machine?**
No. The page, your answers and the journal stay on 127.0.0.1 and in
`~/.decide`. Diagrams are drawn by a copy of Mermaid that ships with decide,
so nothing is loaded from the network. An exported round leaves only when you
send the file to someone, and it holds the questions and pictures of that
one round. A round with a diagram adds about 3.5 MB for Mermaid.

**I closed the tab halfway through.**
Your answers are saved as you go. Open the same link again and carry on.

**The agent stopped waiting before I pressed Done.**
Codex can end its turn while you're still answering. The page says so and
keeps your answers. Send the agent the message the page gives you, and it
picks them up.

**`/decide` or `/decide:swipe`?**
`/decide` when there are a few real choices with three or more options, or
mockups to compare side by side. `/decide:swipe` when the task is still vague
and needs many quick two-answer questions before anyone writes code.

**Can I use it with another agent?**
Anything that can run a shell command can use the CLI:
`node decide.mjs --help`.

## What's new in 3.0

3.0 is a new core and a new page. If you used 2.x, read
[docs/migrating-to-3.md](docs/migrating-to-3.md).

- **Rounds that react.** A spec can carry `rules`: when an answer matches, a
  question becomes a ghost or loses an option, at once and with a reason. Undo
  the answer and the effect goes. The agent can do the same with the new
  `patch` tool, and a reply to your question can change the current card and
  the ones after it. The page lists what changed. It never moves your focus.
- **Live rounds.** With `live: true` the agent hears answers in batches while
  you work, and can patch what is ahead. Without it, only the rules react.
- **Knobs.** A `tune` question shows a live mockup and a panel of controls:
  range, toggle, select, color, text, image. You tune the thing and the agent
  gets the values. Presets, saved variants, phone and desktop side by side,
  and numbers that drive a table.
- **New forms.** `buckets` sorts items into named groups. `tradeoff` is a
  slider between two poles. `spot` marks points on a screenshot. `versus`
  compares 4 to 8 variants in pairs until one wins.
- **Evidence labels.** A pro, con or metric can say `measured`, `estimate` or
  `guess`, with a source.
- **Ready answers.** Open "More actions" under a choice to find "Yes, but...",
  "None, suggest others" and "Later". The agent gets the condition, a request for new
  options, or a deferred decision.
- **A task panel** in both modes: what the task is, what is decided, what is open.
- **A journal map.** The journal shows dates across projects, and a map of
  which decision depends on which and what replaced what.
- **How much to ask.** Three levels (everything, only the irreversible, only
  what you marked as yours) and rules from answers: "don't ask again" and
  "always ask me".
- **Page buttons.** Export this round, save it as an ADR, or "I have 5
  minutes". They run without the agent.
- **One page, installable.** An inbox of open rounds from every project at one
  address, `127.0.0.1:47474`. It can be installed as an app.
- **Answers survive a crash.** Every round is an event log on disk. Kill the
  server at any moment and the next command brings everything back.
- **A new look.** Calmer glass, one accent color, key hints, segmented
  progress, a real card stack and thumb-sized buttons on a phone.

## What changed in 2.2

2.2 replaces the engine under the page. The page itself looks as it did in 2.1.

- **Answers survive a crash.** A round is a log on disk, in
  `~/.decide/projects/<project>/rounds/<id>/`. If the server dies, the next
  command starts a new one, and a reload brings back every answer, note and
  question to the agent.
- **One server for every project.** It listens on 127.0.0.1:47474. Several
  sessions that start at the same moment share it.
- **Answers reach the agent once.** The agent confirms what it took. Answers
  no session collected are announced to the next session in that project.
- **Worktrees of one repository are one project.** They share rounds and the
  decision journal; history from 2.1's per-worktree folders is still read.
- **Specs are checked.** A spec the agent sends must use known fields: an
  unknown one is an error that names the nearest valid field. A spec read back
  from an export or an ADR only gets warnings. 2.x specs and answers still work.
- **Two new tools:** `lint` checks a spec without opening a page, and `stop`
  stops the server.
- **Diagrams** are drawn by a copy of Mermaid 11.17.2 that ships with the
  plugin, in a sandboxed frame. Nothing is loaded from a CDN.
- **Export** writes only inside the project unless you pass `--outside`
  (`outside: true` from the agent).

Sessions started before the update keep their 2.1 server until they end, and
new sessions use the 2.2 one. Both can run at the same time.

## Smaller things in 2.1

- **A time budget.** A spec can say the user has five minutes. The page asks
  what fits, by priority, and lists the questions it left out, so the agent
  knows what it still has to decide.
- **Questions only you answer.** Such a question never gets the agent's
  recommendation filled in and has no "Agent decides" button. Done waits
  until it has an answer.
- **Hesitation.** In a swipe interview, a card you looked at for a long time
  or answered twice reaches the agent marked "not sure or hesitated".
- **Mockup widths and pins.** A mockup switches between 375, 768 and 1440 px.
  Two HTML mockups compare live under one divider. You can pin notes to
  points on a mockup; the pins go into your answer.
- **Inline HTML.** A question, option or card can carry a small HTML snippet
  instead of a file.
- **Simulator screenshots.** The agent can capture the booted iOS simulator
  or a running Android emulator and put the screen into a round.
- **A system notification** when the agent replies or adds cards while the
  page isn't in front of you.

## Development

[![Tests](https://github.com/Forichok/decide/actions/workflows/test.yml/badge.svg)](https://github.com/Forichok/decide/actions/workflows/test.yml)

```bash
node --test
```

The tests start real servers in temp directories and never touch your
`~/.decide`. CI runs them on Linux, macOS and Windows.

## License

[MIT](LICENSE)
