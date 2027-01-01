# Changelog

## [3.6.1](https://github.com/Forichok/decide/releases/tag/v3.6.1) · 2027-01-01

- After you send a question, the text box stays open below the conversation. Type a follow-up without scrolling back to the question mark. Press Escape or click Cancel to close it.

[Changes since 3.6.0](https://github.com/Forichok/decide/compare/v3.6.0...v3.6.1)

## [3.6.0](https://github.com/Forichok/decide/releases/tag/v3.6.0) · 2026-12-31

- Select a phrase in a Markdown plan and send a replacement or a question. When the agent brings back the next draft, see what changed and ask for a missing line back. In the [walkthrough](https://github.com/Forichok/decide/blob/v3.6.0/docs/plan-review.md), try publishing a 61-word note before and after raising the limit from 60 to 80.
- Change one answer in the project journal. The old answer stays in the history. Only decisions explicitly linked to it come up for review.
- Review selected files before committing. Open the line behind a decision and see whether the check ran on that version. A file with changes from several tasks appears in full.
- Ask the agent to repeat a visual check from a pin. For example, try a title of 81 words. The request sends a word count so the agent can generate a sample. Confirm the result on the build you reviewed.
- Check the brief and your answers together before finishing Swipe. If the agent changes the brief while you read, decide asks you to review it again. After you send, you can see when the agent picked up your answers and what it reported.

Run `node scripts/demo-plan.mjs --lang en` from a checkout. A scripted agent edits a temporary plan. [Инструкция на русском](https://github.com/Forichok/decide/blob/v3.6.0/docs/plan-review.ru.md)

[Changes since 3.5.3](https://github.com/Forichok/decide/compare/v3.5.3...v3.6.0)

## [3.5.3](https://github.com/Forichok/decide/releases/tag/v3.5.3) · 2026-12-29

- If you started a session with decide 3.4.0 or earlier, restart it after updating. Sessions using 3.5.0–3.5.2 can stay open.
- The new plugin takes over the same address and keeps saved answers. Starting with 3.5.3, you can reload the page or export a question round to HTML even while your agent replaces the plugin files.
- [Set up automatic updates in Codex Desktop or Claude Code](README.md#automatic-updates).

[Changes since 3.5.2](https://github.com/Forichok/decide/compare/v3.5.2...v3.5.3)

## [3.5.2](https://github.com/Forichok/decide/releases/tag/v3.5.2) · 2026-12-29

- When you accept recommendations, the agent now receives the same answers you see on the confirmation screen. For example, “Pickup only” excludes the delivery area and fee. If you’ve already set a delivery fee, decide keeps it and lets the agent choose between pickup and delivery.
- If an edit in another tab changes what you’re about to send, decide shows the updated answers for you to confirm again.
- On a phone, you can reach the controls for writing your own answer on an illustrated Swipe card. In an exported HTML file, choosing a color preset updates the preview.

[Changes since 3.5.1](https://github.com/Forichok/decide/compare/v3.5.1...v3.5.2)

## [3.5.1](https://github.com/Forichok/decide/releases/tag/v3.5.1) · 2026-12-26

- Fixed a bug that cleared your selection when you answered a question the agent added after the round began. The answer now survives a reload and appears in the agent’s summary and your decision journal.

[Changes since 3.5.0](https://github.com/Forichok/decide/compare/v3.5.0...v3.5.1)

## [3.5.0](https://github.com/Forichok/decide/releases/tag/v3.5.0) · 2026-12-21

- Ask your agent to show issues from any tracker it can read, including Trailby, Jira and GitHub Issues. Search descriptions and comments, group the table by assignee or follow a blocker and return with Esc. You can browse without voting.
- Plan one issue at a time in Swipe. Focus puts the next step, status and priority on one card. Open the discussion, compare two measurements or type your own answer. Your choices stay in decide.
- Open the same issue from a question, an option or an agent reply. In code and visual reviews, check acceptance criteria beside the change.
- Export a collection to a self-contained HTML file. It includes the supplied issues, comments and embedded images, so check who can read them before sharing.

Try the [five-page demo](https://github.com/Forichok/decide/blob/v3.5.0/scripts/demo-issues.mjs) with `node scripts/demo-issues.mjs`. It uses 24 fictional issues and needs no tracker credentials.

[Changes since 3.4.0](https://github.com/Forichok/decide/compare/v3.4.0...v3.5.0)

## [3.4.0](https://github.com/Forichok/decide/releases/tag/v3.4.0) · 2026-12-17

- Swipe again or press Backspace while the previous card is still moving. If a save fails during a recheck, the card returns with its previous answer.
- See which answer changed when you pick an option, reorder a list, move an item between groups or adjust a score.
- Follow the selected verdict or comment type in code review. In visual review, the comparison controls and new markers animate while screenshots stay still.
- Close and reopen a dialog without waiting for it to disappear. New replies animate once. Earlier messages stay still when you reopen the composer.
- Turn on Reduce Motion in your system settings to stop active transitions and skip the next ones.

[Changes since 3.3.0](https://github.com/Forichok/decide/compare/v3.3.0...v3.4.0)

[Earlier releases](https://github.com/Forichok/decide/releases)
