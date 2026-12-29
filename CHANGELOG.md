# Changelog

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
