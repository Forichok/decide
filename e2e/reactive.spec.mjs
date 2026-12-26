import { readFileSync } from "node:fs";
import { test, expect } from "@playwright/test";
import { startDecide, spec } from "./helpers.mjs";
import { card, openRound, opt } from "./ui.mjs";

let d;
test.beforeAll(async () => {
  d = await startDecide({ name: "reactive" });
});
test.afterAll(async () => d?.stop());

const filler = (n) => Array.from({ length: n }, (_, i) => ({ id: `f${i}`, type: "text", title: `Filler ${i}?`, why: "Makes the page long." }));

test("a ghost patch greys the question out with its reason and one click brings it back", async ({ page }) => {
  const id = await d.open(spec());
  await openRound(page, d, id);
  await d.patch(id, { ghost: "tabs" }, { reason: "No pages are needed for the demo" });
  const tabs = card(page, "tabs");
  await expect(tabs).toHaveClass(/st-ghost/);
  await expect(tabs.locator(".q-state")).toContainText("No pages are needed for the demo");
  await tabs.locator('[data-act="restore"]').click();
  await expect(tabs).not.toHaveClass(/st-ghost/);
  await expect(tabs.locator(".q-state")).toHaveCount(0);
});

test("a ghost question leaves the count in the header and the footer", async ({ page }) => {
  const id = await d.open(spec());
  await openRound(page, d, id);
  await d.patch(id, { ghost: "tabs" }, { reason: "Not needed" });
  await expect(card(page, "tabs")).toHaveClass(/st-ghost/);
  await expect(page.locator("#bar .bar-count")).toHaveText("0 of 2 decided", { timeout: 2000 });
});

test("a reworded question is marked changed with its reason and what it was", async ({ page }) => {
  const id = await d.open(spec());
  await openRound(page, d, id);
  await d.patch(id, { set: { id: "db", title: "Which database for production?" } }, { reason: "Scope moved to production" });
  const db = card(page, "db");
  await expect(db).toHaveClass(/st-changed/);
  await expect(db.locator(".q-state")).toContainText("Scope moved to production");
  await db.locator('[data-act="was"]').click();
  await expect(db.locator(".state-was")).toContainText("Which database?");
});

test("a reworded question shows its new title", async ({ page }) => {
  const id = await d.open(spec());
  await openRound(page, d, id);
  await d.patch(id, { set: { id: "db", title: "Which database for production?" } }, { reason: "Scope moved to production" });
  await expect(card(page, "db").locator(".q-state")).toBeVisible();
  await expect(card(page, "db").locator(".q-title")).toHaveText("Which database for production?", { timeout: 2000 });
});

test("new options and a new question appear, marked new, without a reload", async ({ page }) => {
  const id = await d.open(spec());
  await openRound(page, d, id);
  await d.patch(
    id,
    [
      { addOptions: { question: "db", options: [{ id: "duck", label: "DuckDB", then: "Embedded analytics." }] } },
      { add: { item: { id: "region", type: "single", title: "Which region?", why: "Latency.", options: [{ id: "eu", label: "EU", then: "Closer to users." }, { id: "us", label: "US", then: "Cheaper." }] }, after: "db" }, reason: "Latency came up" },
    ],
    { reason: "The agent found a lighter option" },
  );
  await expect(opt(page, "db", "duck")).toBeVisible({ timeout: 2000 });
  await expect(card(page, "region")).toHaveClass(/st-new/);
  await expect(card(page, "region").locator(".q-state")).toContainText("Latency came up");
});

test("focus and scroll position are the same before and after a patch", async ({ page }) => {
  const long = spec();
  long.questions.push(...filler(8));
  const id = await d.open(long);
  await openRound(page, d, id);
  const field = card(page, "f3").locator("textarea.answer-text");
  await field.scrollIntoViewIfNeeded();
  await field.click();
  await field.fill("half a thought");
  const before = await page.evaluate(() => ({ y: Math.round(scrollY), focus: document.activeElement?.className, text: document.activeElement?.value }));
  await d.patch(id, [{ ghost: "tabs" }, { set: { id: "db", title: "Which database, really?" } }], { reason: "Rethinking" });
  await expect(card(page, "tabs")).toHaveClass(/st-ghost/);
  const after = await page.evaluate(() => ({ y: Math.round(scrollY), focus: document.activeElement?.className, text: document.activeElement?.value }));
  expect(after.focus).toBe(before.focus);
  expect(after.text).toBe("half a thought");
  expect(Math.abs(after.y - before.y)).toBeLessThanOrEqual(2);
});

test("the question being typed in is not repainted and says it was updated", async ({ page }) => {
  const id = await d.open(spec());
  await openRound(page, d, id);
  const field = card(page, "name").locator("textarea.answer-text");
  await field.click();
  await field.fill("Atlas");
  await d.patch(id, { set: { id: "name", title: "What should it be named?" } }, { reason: "Wording only" });
  await expect(card(page, "name").locator(".q-state")).toContainText("Changed");
  // A second change while the user is still typing there is said in one line, not repainted.
  await d.patch(id, { set: { id: "name", title: "What do we name it?" } }, { reason: "Wording again" });
  await expect(card(page, "name").locator(".q-state")).toContainText("This question was updated");
  await expect(field).toBeFocused();
  await expect(field).toHaveValue("Atlas");
});

test("a rule in the spec ghosts a question the moment an answer changes, and undoes it", async ({ page }) => {
  const s = spec({ rules: [{ when: { question: "db", in: ["sqlite"] }, reason: "SQLite needs no admin pages", do: [{ ghost: ["tabs"] }] }] });
  const id = await d.open(s);
  await openRound(page, d, id);
  await opt(page, "db", "sqlite").click();
  await expect(card(page, "tabs")).toHaveClass(/st-ghost/);
  await expect(card(page, "tabs").locator(".q-state")).toContainText("SQLite needs no admin pages");
  await opt(page, "db", "pg").click();
  await expect(card(page, "tabs")).not.toHaveClass(/st-ghost/);
});

test("a question removed before the user saw it leaves the page and the count", async ({ page }) => {
  const s = spec();
  s.questions.push(...filler(20));
  const id = await d.open(s);
  await openRound(page, d, id);
  await expect(page.locator("#bar .bar-count")).toContainText("of 23");
  await d.patch(id, { remove: ["f19"] }, { reason: "Not needed after all" });
  await expect(card(page, "f19")).toHaveCount(0);
  await expect(page.locator("#bar .bar-count")).toContainText("of 22");
});

test("a rule ghosts a question and removes an option, and changing the answer undoes both", async ({ page }) => {
  const raw = JSON.parse(readFileSync(new URL("../examples/v3/reactive.questions.json", import.meta.url), "utf8"));
  const id = await d.open(raw);
  await openRound(page, d, id);
  await opt(page, "login", "link").click();
  await expect(card(page, "recover")).toHaveClass(/st-ghost/);
  await expect(opt(page, "store", "guest")).toHaveCount(0);
  await opt(page, "login", "password").click();
  await expect(card(page, "recover")).not.toHaveClass(/st-ghost/);
  await expect(opt(page, "store", "guest")).toHaveCount(1);
});

test("a ghost question no longer appears in the final answer check", async ({ page }) => {
  const id = await d.open(spec());
  await openRound(page, d, id);
  await d.patch(id, { ghost: "tabs" }, { reason: "Out of scope" });
  await expect(card(page, "tabs")).toHaveClass(/st-ghost/);
  await page.locator(".bar-done").click();
  await expect(page.locator(".rv-row")).toHaveCount(2, { timeout: 1200 });
  await page.locator("#overlay .btn.primary").click();
  await expect(page.locator(".done-view")).toBeVisible();
  expect((await d.round(id)).result.answers).not.toHaveProperty("tabs");
});

test("an added question keeps the selected answer through reload, Done and the journal", async ({ page }) => {
  const id = await d.open(spec(), { live: true });
  const question = {
    id: "region", title: "Which region?", why: "Latency.",
    options: [{ id: "eu", label: "Europe", recommended: true }, { id: "us", label: "America" }],
  };
  await d.patch(id, { add: { question, after: "name" } }, { reason: "New region available" });
  await openRound(page, d, id);
  await expect(card(page, "region")).toHaveClass(/st-new/);
  const saved = page.waitForResponse(r => r.url().endsWith(`/api/rounds/${id}/answer`));
  await opt(page, "region", "eu").click();
  expect((await saved).status()).toBe(200);
  await page.reload();
  await expect(opt(page, "region", "eu")).toHaveAttribute("aria-checked", "true");
  await page.locator(".bar-done").click();
  await expect(page.locator(".rv-row").filter({ hasText: question.title })).toContainText("Europe");
  await page.locator(".review .btn.primary").click();
  await expect(page.locator(".done-view")).toBeVisible();
  const { result } = await d.round(id);
  expect(result.answers.region).toEqual({ selected: ["eu"] });
  expect(result.digest).toContain("[region] Which region? → Europe");
  await page.reload();
  await expect(page.locator(".done-view")).toContainText(question.title);
  const { entries } = await d.must("GET", "/api/journal");
  expect(entries.find(e => e.round === id).questions).toContain(question.title);
});
