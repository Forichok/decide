import { test, expect } from "@playwright/test";
import { startDecide, spec } from "./helpers.mjs";
import { card, clickAfterLayout, openMoreActions, openRound, opt, until } from "./ui.mjs";

let d;
test.beforeAll(async () => {
  d = await startDecide({ name: "reply" });
});
test.afterAll(async () => d?.stop());

// Drains the outbox the way a waiting agent does: next, then ack, until the wanted kind shows up.
async function takeKind(id, kind, tries = 6) {
  for (let i = 0; i < tries; i++) {
    const item = await d.next(id, { timeout: 800 });
    if (!item) continue;
    await d.ack(id, item.seq);
    if (item.kind === kind) return item;
  }
  return null;
}

test("a question to the agent reaches it and the reply shows in the thread", async ({ page }) => {
  const id = await d.open(spec(), { live: true });
  await openRound(page, d, id);
  await card(page, "db").locator('[data-flag="explain"]').click();
  await card(page, "db").locator("textarea.ask-input").fill("Why Postgres?");
  await card(page, "db").locator(".ask-row .btn.primary").click();

  const ask = await takeKind(id, "ask");
  expect(ask, "the agent gets the question").toBeTruthy();
  expect(JSON.stringify(ask.payload)).toContain("Why Postgres?");

  await d.explain(id, "db", "Because it handles the load you described.");
  const reply = card(page, "db").locator(".msg.agent .msg-text");
  await expect(reply).toContainText("Because it handles the load", { timeout: 10_000 });
});

test("keep asking below a long conversation without reopening the question", async ({ page }) => {
  const id = await d.open(spec(), { live: true });
  await d.explain(id, "db", "Background on backups. ".repeat(200));
  await openRound(page, d, id);
  const db = card(page, "db");
  const help = db.locator(".q-explain");
  const input = db.locator(".ask-input");
  await help.click();
  await expect(input).toBeFocused();
  await input.fill("Why Postgres?");
  await clickAfterLayout(db.locator(".ask-row .primary"), db.locator(".thread"));
  await expect(db.locator(".msg.me .msg-text")).toHaveText("Why Postgres?");
  await expect(input).toBeFocused();
  await expect(input).toHaveValue("");
  await expect(help).not.toBeInViewport();
  await expect(input).toBeInViewport();
  await expect(db.locator(".ask-prompts")).toBeVisible();
  await d.explain(id, "db", "The primary replicates changes. ".repeat(150));
  await expect(db.locator(".msg.agent").last()).toContainText("replicates");
  await expect(input).toBeInViewport();
  await page.keyboard.type("How often?");
  await page.keyboard.press("Control+Enter");
  await expect(db.locator(".msg.me .msg-text")).toHaveText(["Why Postgres?", "How often?"]);
  await expect(input).toHaveValue("");
  await expect(input).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(input).toHaveCount(0);
  await expect(help).toHaveAttribute("aria-expanded", "false");
});

test.extend({ serviceWorkers: "block" })("a failed question stays editable for retry", async ({ page }) => {
  const id = await d.open(spec(), { live: true });
  await openRound(page, d, id);
  const db = card(page, "db");
  await db.locator(".q-explain").click();
  const input = db.locator(".ask-input");
  await input.fill("Why?");
  await page.route("**/ask", route => route.fulfill({ status: 503, json: {} }), { times: 1 });
  await input.press("Control+Enter");
  await expect(page.getByText("Couldn’t send the question. Try again.")).toBeVisible();
  await expect(input).toHaveValue("Why?");
  await expect(input).toBeFocused();
  await expect(input).toBeEditable();
  await input.press("Control+Enter");
  await expect(input).toHaveValue("");
  await expect(db.locator(".msg.me .msg-text")).toHaveText(["Why?"]);
});

test("a reply that carries a patch lists under it what it changed", async ({ page }) => {
  const id = await d.open(spec(), { live: true });
  await openRound(page, d, id);
  await card(page, "db").locator('[data-flag="explain"]').click();
  await card(page, "db").locator(".ask-row .btn.primary").click();
  await takeKind(id, "ask");
  await d.explain(id, "db", "I reworded the question and dropped the pages one.", {
    patch: { ops: [{ ghost: "tabs" }], reason: "Pages do not matter now" },
    changes: [{ op: "replace", title: "Which database?" }, { op: "remove", title: "Which pages come first?" }],
  });
  const list = card(page, "db").locator(".msg-changes");
  await expect(list).toContainText("This reply changed", { timeout: 10_000 });
  await expect(list.locator("li.op-replace")).toContainText("Which database?");
  await expect(list.locator("li.op-remove")).toContainText("Which pages come first?");
  await expect(card(page, "db").locator(".ask-log")).not.toContainText("false", { timeout: 1000 });
  // The patch itself took effect.
  await expect(card(page, "tabs")).toHaveClass(/st-ghost/);
});

test("'none, suggest others' reaches a listening agent as a request", async ({ page }) => {
  const id = await d.open(spec(), { live: true });
  await openRound(page, d, id);
  const db = card(page, "db");
  await openMoreActions(db);
  await clickAfterLayout(db.locator('[data-quick="none"]'), db.locator(".actions"));
  await db.locator(".quick-input").fill("something managed");
  await clickAfterLayout(db.locator(".quick-save"));
  const req = await takeKind(id, "request");
  expect(req, "the agent gets a request").toBeTruthy();
  expect(JSON.stringify(req.payload)).toContain("something managed");
});

test("without a live agent 'none' stays a flag in the answers", async ({ page }) => {
  const id = await d.open(spec(), { live: false });
  await openRound(page, d, id);
  await openMoreActions(card(page, "db"));
  await card(page, "db").locator('[data-quick="none"]').click();
  await card(page, "db").locator(".quick-save").click();
  const a = await until(async () => {
    const x = (await d.answers(id)).db;
    return x?.flag === "none" ? x : null;
  });
  expect(a.flag).toBe("none");
  await expect(opt(page, "db", "pg")).toHaveAttribute("aria-checked", "false");
});

test("a highlighted phrase is quoted, replies leave a follow-up intact, and search finds them", async ({ page }) => {
  const id = await d.open(spec(), { live: true });
  await openRound(page, d, id);
  const db = card(page, "db");
  await db.locator(".opt-then").first().evaluate(el => window.getSelection().selectAllChildren(el));
  const help = db.locator(".q-explain");
  await help.click();
  const input = db.locator(".ask-input");
  await expect(input).toHaveValue(/Runs in a container/);
  await input.press("Control+Enter");
  const ask = await takeKind(id, "ask");
  expect(JSON.stringify(ask.payload)).toContain("Runs in a container");
  await expect(input).toHaveValue("");
  await expect(input).toBeFocused();
  await input.fill("Follow-up");
  await d.explain(id, "db", "The package includes the runtime.");
  await expect(db.locator(".msg.agent")).toContainText("runtime");
  await expect(input).toBeFocused();
  await expect(input).toHaveValue("Follow-up");
  await input.press("Escape");
  await page.locator(".bar-jump").click();
  await page.locator('[data-filter="chat"]').click();
  await page.locator(".jump-query").fill("runtime");
  await expect(page.locator(".jump-item")).toHaveCount(1);
  await expect(page.locator(".jump-item")).toContainText("runtime");
});

test("a preset asks once without changing the saved choice", async ({ page }) => {
  const id = await d.open(spec(), { live: true });
  await openRound(page, d, id);
  await opt(page, "db", "pg").click();
  const db = card(page, "db");
  await db.locator(".q-explain").click();
  await db.getByRole("button", { name: "Give an example" }).click();
  const request = await takeKind(id, "ask");
  expect(JSON.stringify(request.payload)).toContain("concrete example");
  await expect(db.locator(".msg.me")).toHaveCount(1);
  await expect(opt(page, "db", "pg")).toHaveAttribute("aria-checked", "true");
});
