import { test, expect } from "@playwright/test";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { startDecide, writeFile } from "./helpers.mjs";

let d;
test.beforeAll(async () => { d = await startDecide({ name: "issues" }); });
test.afterAll(async () => d?.stop());
const issues = [
  { id: "retry", tracker: "Jira", key: "JD-4488", title: "Keep one task after reconnect",
    description: "Drop the **response**. <img src=https://private.invalid/a>",
    url: "https://private.invalid/JD-4488", assignee: "Anna", status: "Open", criteria: ["Reuse the original ID."],
    comments: [{ text: "Reproduced on the staging server." }], relations: [{ kind: "blockedBy", ref: "call" }],
    agent: { recommendation: "Check the transport first." } },
  { id: "call", tracker: "Trailby", key: "TB-14", title: "Preserve the call ID", status: "In review",
    relations: [{ kind: "blocks", ref: "retry" }] },
  { id: "other", tracker: "In-house", key: "JD-4488", title: "Only in the other workspace" }
];
const browse = { title: "MCP issues", browse: true, issues };
const questions = { title: "Priorities", issues, issueRefs: ["retry"], questions: [
  { id: "q", title: "What comes first?", issueRefs: ["retry"], options: [
    { id: "a", label: "Transport", issueRefs: ["call"] }, { id: "b", label: "Logs" },
  ] },
] };
const detail = id => '.issue-detail[data-issue="' + id + '"]';
const card = id => '.issue-card[data-issue="' + id + '"]';

test("browse a collection without a vote, follow a dependency, ask and see a live change", async ({ page }) => {
  const requests = [];
  page.on("request", r => { if (r.url().includes("private.invalid")) requests.push(r.url()); });
  const id = await d.open(browse, { live: true });
  await page.goto(d.url(id));
  await expect(page.locator(".issue-entry")).toHaveCount(3);
  await expect(page.locator(".opt, .bar-next")).toHaveCount(0);
  await expect(page.locator(detail("retry"))).toContainText("Reuse the original ID.");
  await expect(page.locator(".issue-agent")).toContainText("Check the transport first.");
  const search = page.locator(".issue-search input");
  await search.fill("staging");
  await expect(page.locator(".issue-entry")).toHaveCount(1);
  await page.locator('[data-ref="call"]').click();
  await expect(page.locator(detail("call"))).toContainText("Trailby");
  await page.keyboard.press("ArrowDown");
  await expect(page.locator(detail("call"))).toContainText("Trailby");
  await page.keyboard.press("Escape");
  await expect(search).toHaveValue("staging");
  await page.locator(detail("retry") + ' [data-action="ask"]').click();
  const field = page.locator(".round-thread-input");
  await expect(field).toHaveValue(/JD-4488/);
  await field.pressSequentially("Please check the fix.");
  await field.press("Enter");
  const item = await d.next(id);
  expect(item.kind).toBe("message");
  expect(item.payload.message.text).toContain("retry");
  await d.explain(id, undefined, "Verified in Trailby", { askId: item.payload.message.id, issueRefs: ["call"] });
  await page.locator(".round-thread-panel " + card("call")).click();
  await expect(page.locator("dialog.issue-dialog")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.locator(".round-thread-panel")).toBeVisible();
  await page.keyboard.press("Escape");
  await d.patch(id, { upsertIssues: [{ id: "retry", title: "Return the existing issue" }] });
  await expect(page.locator(detail("retry"))).toContainText("Return the existing issue");
  await expect(search).toHaveValue("staging");
  await page.reload();
  await expect(page.locator(detail("retry"))).toContainText("Return the existing issue");
  expect(requests).toEqual([]);
  await page.locator(".browse-close").click();
  await expect.poll(async () => (await d.round(id)).result?.browse).toBe(true);
  expect((await d.round(id)).result.answers).toEqual({});
  await page.locator("details.sum > summary").click();
  await search.fill("staging");
  await page.locator('[data-ref="call"]').click();
  await d.open({ title: "Another round", questions: [{ id: "test", title: "Who?", type: "text" }] });
  await expect(page.locator(detail("call"))).toBeVisible();
  await expect(search).toHaveValue("staging");
});

test("questions, context, options and offline export use the same local issue without voting", async ({ page }) => {
  const id = await d.open(questions);
  await page.goto(d.url(id));
  await expect(page.locator("header " + card("retry"))).toBeVisible();
  const option = page.locator('.opt[data-oid="a"]');
  await option.locator(card("call")).click();
  await expect(page.locator("dialog " + detail("call"))).toBeVisible();
  await page.keyboard.press("1");
  await page.keyboard.press("Escape");
  await expect(option).toHaveAttribute("aria-checked", "false");
  await d.patch(id, { upsertIssues: [{ id: "retry", title: "Updated in both places" }] });
  await expect(page.locator(card("retry"))).toHaveText([/Updated in both places/, /Updated in both places/]);
  await d.patch(id, { addOptions: { question: "q", options: [{ id: "c", label: "Local tracker", issueRefs: "other" }] } });
  const { file } = await d.must("POST", "/api/rounds/" + id + "/export", {});
  await page.goto(pathToFileURL(file).href);
  await expect(page.locator('.opt[data-oid="c"] ' + card("other"))).toBeVisible();
  await page.locator(".card " + card("retry")).click();
  await expect(page.locator("dialog " + detail("retry"))).toContainText("Updated in both places");
  await expect(page.locator('dialog [data-action="ask"]')).toHaveCount(0);
  await page.locator('dialog [data-ref="call"]').click();
  await expect(page.locator("dialog " + detail("call"))).toContainText("Trailby");
});

test("a replacement reaches the send dialog, the agent and a reopened summary", async ({ page }) => {
  const id = await d.open({ ...questions, issueRefs: [] });
  await page.goto(d.url(id));
  await d.patch(id, { set: { id: "q", issueRefs: "other" } });
  await expect(page.locator(".card " + card("other"))).toBeVisible();
  await page.locator('.opt[data-oid="a"] .opt-label').click();
  await page.locator("#bar .bar-done").click();
  await page.locator(".rv-list " + card("call")).click();
  await expect(page.locator("dialog " + detail("call"))).toBeVisible();
  await page.keyboard.press("Escape");
  await page.locator("#overlay .review .btn.primary").click();
  await expect(page.locator(".sum-row " + card("other"))).toBeVisible();
  await expect(page.locator(".sum-row " + card("retry"))).toHaveCount(0);
  expect((await d.round(id)).result.answers.q.issueRefs).toEqual(["other", "call"]);
  await page.reload();
  await expect(page.locator(".sum-row " + card("other"))).toBeVisible();
  await expect(page.locator(".sum-row " + card("call"))).toBeVisible();
});

test("exported collection works without an agent and makes no network requests", async ({ page }) => {
  const id = await d.open(browse);
  const { file } = await d.must("POST", "/api/rounds/" + id + "/export", {});
  const external = [];
  page.on("request", r => { if (/^https?:/.test(r.url())) external.push(r.url()); });
  await page.goto(pathToFileURL(file).href);
  await expect(page.locator(".issue-entry")).toHaveCount(3);
  await expect(page.locator('.browse-close, .round-thread-button, [data-action="ask"]')).toHaveCount(0);
  await page.locator(".issue-comments summary").click();
  await expect(page.locator(".issue-comments")).toContainText("Reproduced");
  await page.locator('[data-ref="call"]').click();
  await page.keyboard.press("Escape");
  await expect(page.locator(".issue-comments")).toHaveAttribute("open", "");
  expect(external).toEqual([]);
});

test("on a phone the full collection fits, and returning from the last row keeps its place", async ({ page }) => {
  const sample = JSON.parse(readFileSync(new URL("../examples/issues.questions.json", import.meta.url), "utf8"));
  const id = await d.open(sample);
  await page.setViewportSize({ width: 375, height: 600 });
  await page.goto(d.url(id).replace("/#", "/?lang=ru#"));
  const close = page.locator(".browse-close");
  await expect(close).toBeVisible();
  expect(await close.evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
  await page.locator('[data-action="table"]').click();
  const last = page.locator(".issue-entry").last();
  await expect(last).toContainText("JD-4531");
  await last.scrollIntoViewIfNeeded();
  const top = () => page.locator(".issue-list").evaluate(el => el.scrollTop);
  const position = await top();
  expect(position).toBeGreaterThan(0);
  await last.click();
  await expect(page.locator(detail("JD-4531"))).toBeVisible();
  await page.locator('[data-action="back"]').click();
  await expect(last).toBeFocused();
  expect(await top()).toBe(position);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});

test("a reply can bring the first issue while disconnected and arrive before the catalogue", async ({ page }) => {
  const id = await d.open({ title: "Context", questions: [{ id: "q", title: "When?", type: "text" }] });
  await page.addInitScript(() => {
    const connect = window.EventSource;
    window.EventSource = class extends connect {
      constructor(...args) { super(...args); window.eventsForTest = this; }
    };
  });
  await page.goto(d.url(id));
  await page.locator(".round-thread-button").click();
  const draft = page.locator(".round-thread-input");
  await draft.fill("Keep this draft");
  await page.evaluate(() => {
    window.eventsForTest.close();
    window.eventsForTest.onerror();
  });
  await d.explain(id, undefined, "See the blocker", {
    issueRefs: ["call"], patch: { ops: [{ upsertIssues: issues }] },
  });
  let unblock;
  const gate = new Promise(resolve => { unblock = resolve; });
  await page.route("**/api/rounds/" + id, async route => { await gate; await route.continue(); });
  await page.evaluate(() => window.eventsForTest.onopen());
  try {
    await expect(page.locator(".round-thread-log")).toContainText("See the blocker");
  } finally { unblock(); }
  await expect(page.locator(".round-thread-log " + card("call"))).toContainText("Preserve the call ID");
  await expect(draft).toHaveValue("Keep this draft");
});

test("ranking, buckets and pairwise options let you inspect a task without changing the answer", async ({ page }) => {
  const options = [{ id: "a", label: "Transport", issueRefs: "call" }, { id: "b", label: "Writes", issueRefs: "retry" }];
  const id = await d.open({ title: "Queue", issues, questions: [
    { id: "r", type: "rank", title: "In what order?", options },
    { id: "b", type: "buckets", title: "When?", buckets: ["Now", "Later"], options },
    { id: "v", type: "versus", title: "Which first?", options: [...options, { id: "c", label: "Logs" }, { id: "d", label: "Search" }] },
  ] });
  await page.goto(d.url(id));
  for (const q of ["r", "b", "v"]) {
    const button = page.locator("#q-" + q + " " + card("call"));
    await button.focus();
    await button.press("Enter");
    await expect(page.locator("dialog " + detail("call"))).toBeVisible();
    await page.keyboard.press("ArrowRight");
    await page.keyboard.press("Escape");
    await expect(button).toBeFocused();
  }
  await expect(page.locator(".vs-side")).toHaveCount(2);
  expect((await d.round(id)).answers).toEqual({});
});

test("reading a card or a side in Swipe never picks a side", async ({ page }) => {
  const id = await d.open({ title: "Plan", issues, cards: [
    { id: "q", title: "Do this now?", issueRefs: ["retry"], left: "Later", right: { label: "Plan", issueRefs: ["call"] } }
  ] }, { mode: "swipe" });
  await page.goto(d.url(id));
  for (const ref of ["retry", "call"]) {
    await page.locator(".sw-card.front " + card(ref)).click();
    await expect(page.locator("dialog " + detail(ref))).toBeVisible();
    await page.keyboard.press("ArrowRight");
    await page.keyboard.press("Escape");
    await expect(page.locator(".sw-card.front")).toBeVisible();
  }
  expect((await d.round(id)).swipe.answers).toEqual({});
  await page.keyboard.press("ArrowRight");
  await expect.poll(async () => (await d.round(id)).swipe.answers.q?.side).toBe("right");
});

test("Focus links open long sections below the reader bar and stay in sync", async ({ page }) => {
  const task = { ...issues[0], relations: [], description: "Dispatch notes. ".repeat(120),
    changes: Array.from({ length: 14 }, (_, i) => ({ label: "Review " + i, url: "https://example.org/" + i })),
    comments: [{ text: "On the road. ".repeat(180) }] };
  const id = await d.open({ title: "Focus", issues: [task], cards: [
    { id: "q", title: "Review the route?", issueRefs: task.id, left: "Later", right: "Plan",
      chart: { type: "bar", labels: ["Current", "Goal"], series: [34, 15], unit: "min" } },
  ] }, { mode: "swipe" });
  await page.setViewportSize({ width: 390, height: 720 });
  await page.goto(d.url(id));
  const front = page.locator(".sw-card.front");
  await expect(front.locator(".sw-comparison b")).toHaveText(["34 min", "15 min"]);
  const jump = name => front.locator('[data-jump="' + name + '"]');
  for (const [name, tag] of [["comments", "summary"], ["changes", "h3"]]) {
    await jump(name).click();
    const heading = page.locator("dialog .issue-" + name + " " + tag);
    await expect(heading).toBeFocused();
    await expect(heading).toBeInViewport();
    expect(await heading.evaluate(el => el.getBoundingClientRect().top >=
      el.closest(".issue-detail").querySelector(".issue-bar").getBoundingClientRect().bottom)).toBe(true);
    await page.keyboard.press("Escape");
    await expect(jump(name)).toBeFocused();
  }
  await d.patch(id, { upsertIssues: [{ id: task.id, comments: [], changes: [] }] });
  await expect(jump("comments")).toBeHidden();
  await expect(jump("changes")).toBeHidden();
  expect((await d.round(id)).swipe.answers).toEqual({});
});

const focusIssue = {
  id: "handoff",
  key: "OPS-4571",
  tracker: "Trailby",
  project: "Dispatch Operations",
  status: "In review",
  priority: "High",
  title: "Preserve the previous dispatcher’s handoff notes when a warehouse changes its overnight pickup window after a driver has accepted the route",
};
const focusCard = {
  id: "handoff",
  title: "Keep handoff notes when pickup times change?",
  tldr: "Drivers can still see the previous shift’s instructions when dispatch moves a pickup after they accept it.",
  then: "Check the overnight route before changing the daytime flow.",
  issueRefs: ["handoff"],
  left: "Defer",
  right: "Keep notes",
};
const briefText = "Start with the overnight depot.";

for (const viewport of [{ width: 1280, height: 577 }, { width: 390, height: 844 }]) {
  test(`the Focus task opens in place and the mixed deck still advances at ${viewport.width}×${viewport.height}`, async ({ page }) => {
    const id = await d.open({
      title: "Review dispatch tasks",
      goal: "Choose the next dispatch changes.",
      brief: [{ kind: "note", text: briefText }],
      issues: [focusIssue],
      cards: [focusCard, { id: "ordinary", title: "Show depot hours?", left: "Hide", right: "Show" }],
    }, { mode: "swipe" });
    await page.setViewportSize(viewport);
    await page.goto(d.url(id));

    const front = page.locator(".sw-card.front");
    const trigger = front.locator(card(focusIssue.id)).first();
    await expect(front.getByRole("heading", { name: focusCard.title })).toBeVisible();
    await expect(front.getByText(focusCard.tldr)).toBeVisible();
    await expect(trigger).toBeInViewport({ ratio: 0.9 });
    const bounds = await trigger.boundingBox();
    const center = { x: bounds.x + bounds.width / 2, y: bounds.y + bounds.height / 2 };
    expect(await trigger.evaluate((el, { x, y }) => el.contains(document.elementFromPoint(x, y)), center)).toBe(true);
    await page.mouse.click(center.x, center.y);
    const reader = page.locator("dialog " + detail(focusIssue.id));
    await expect(reader.getByRole("heading", { name: focusIssue.title })).toBeVisible();
    await page.keyboard.press("ArrowRight");
    await page.keyboard.press("Escape");
    await expect(reader).toBeHidden();
    await expect(trigger).toBeFocused();
    expect((await d.round(id)).swipe.answers).toEqual({});

    await expect(front).toHaveClass(/\bsw-focus\b/);
    for (const text of [focusIssue.key, focusIssue.project, focusIssue.status, focusIssue.priority]) {
      await expect(front.getByText(text, { exact: true })).toBeVisible();
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(viewport.width);
    const facet = front.locator(".sw-facets-toggle");
    await facet.click();
    await expect(front.getByText(focusCard.then)).toBeVisible();
    await facet.click();

    const brief = page.locator(".sw-brief-toggle");
    await brief.click();
    await expect(page.getByText(briefText)).toBeVisible();
    await brief.click();

    const updated = "Keep the original dispatch notes after a pickup change";
    await d.patch(id, { upsertIssues: [{ id: focusIssue.id, title: updated }] });
    await expect(front).toHaveAttribute("data-card", focusCard.id);
    await trigger.click();
    await expect(reader.getByRole("heading", { name: updated })).toBeVisible();
    await page.keyboard.press("Escape");

    await front.locator(".sw-side-pick").filter({ hasText: focusCard.right }).click();
    await expect(front).toHaveAttribute("data-card", "ordinary");
    await expect(front).not.toHaveClass(/\bsw-focus\b/);
    await expect(front.getByRole("heading", { name: "Show depot hours?" })).toBeVisible();
    await expect.poll(async () => (await d.round(id)).swipe.answers.handoff?.side).toBe("right");
    await page.keyboard.press("Backspace");
    await expect(front).toHaveClass(/\bsw-focus\b/);
    await expect.poll(async () => (await d.round(id)).swipe.answers).toEqual({});
    await page.keyboard.press("ArrowLeft");
    await expect(front).toHaveAttribute("data-card", "ordinary");
    await page.keyboard.press("ArrowRight");
    // Different cards are persisted independently.
    await expect.poll(async () => (await d.round(id)).swipe.answers).toMatchObject({
      handoff: { side: "left" }, ordinary: { side: "right" },
    });
  });
}

test.describe("touching an issue on the deck", () => {
  test.use({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  test("reader gestures cannot swipe the deck and a drag on the heading still works", async ({ page, browserName }) => {
    test.skip(browserName !== "chromium", "Driving touch movement requires CDP.");
    const id = await d.open({ title: "Plan", issues, cards: [
      { id: "q", title: "Plan this?", issueRefs: ["retry"], left: "Later", right: "Plan" },
      { id: "next", title: "Next?", left: "Later", right: "Plan" },
    ] }, { mode: "swipe" });
    await page.goto(d.url(id));
    const cdp = await page.context().newCDPSession(page);
    const touch = (type, touchPoints) => cdp.send("Input.dispatchTouchEvent", { type, touchPoints });
    async function drag(el) {
      await expect(el).toBeInViewport();
      const bounds = await el.boundingBox();
      const x = bounds.x + bounds.width / 2, y = bounds.y + bounds.height / 2;
      await touch("touchStart", [{ x, y }]);
      for (const step of [30, 60, 90, 120]) await touch("touchMove", [{ x: x + step, y }]);
      await touch("touchEnd", []);
    }
    const front = page.locator(".sw-card.front");
    const trigger = front.locator(card("retry"));
    await drag(trigger);
    await expect(front).toHaveAttribute("data-card", "q");
    await trigger.tap();
    await drag(page.locator("dialog.issue-dialog h2"));
    await page.locator("dialog [data-action=close]").tap();
    await expect(front).toHaveAttribute("data-card", "q");
    expect((await d.round(id)).swipe.answers).toEqual({});
    await drag(front.getByRole("heading").first());
    await expect(front).toHaveAttribute("data-card", "next");
    await expect.poll(async () => (await d.round(id)).swipe.answers.q?.side).toBe("right");
  });
});

test("code review and visual acceptance keep the original criteria beside the change", async ({ page }) => {
  const git = (...args) => execFileSync("git", ["-c", "user.name=Test", "-c", "user.email=test@example.invalid", "-c", "commit.gpgsign=false", ...args], { cwd: d.project });
  git("init", "-q", "-b", "main");
  for (const version of ["before", "after"]) {
    if (version === "after") git("switch", "-qc", "feature");
    writeFile(d.project, "call.js", "send(" + (version === "after" ? "existingID" : "") + ");\n");
    git("add", "call.js");
    git("commit", "-qm", version);
  }
  const specs = {
    review: { title: "Reconnect", issues, reviewers: { none: "Fixture with no agents." }, chapters: [{ id: "rpc", title: "Transport", hunks: ["call.js"], issueRefs: ["retry"] }] },
    visual: { title: "Reconnect", issues, summary: ["Show progress"], tasks: [
      { id: "rpc", title: "Resume", beforeText: "No activity", afterText: "Shows progress", steps: ["Reconnect"], expected: "One row", manualOnly: true, issueRefs: ["retry"] }
    ] }
  };
  for (const [mode, spec] of Object.entries(specs)) {
    const { id } = await d.must("POST", "/api/rounds", { project: d.project, base: "main", head: "feature", open: false, mode, spec, specFile: writeFile(d.project, mode + ".json", JSON.stringify(spec)) });
    await page.goto(d.url(id));
    const section = page.locator(mode === "review" ? ".cr-chapter" : ".va-task");
    await expect(section).toContainText("Reuse the original ID.");
    await section.locator(card("retry")).click();
    await expect(page.locator("dialog " + detail("retry"))).toBeVisible();
    await page.keyboard.press("1");
    await page.keyboard.press("Escape");
    if (mode === "visual") expect((await d.round(id)).visual.taskDecisions).toEqual({});
    else expect((await d.round(id)).review.read).toEqual({});
  }
});
