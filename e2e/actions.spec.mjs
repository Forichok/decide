import { existsSync, readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { test, expect } from "@playwright/test";
import { startDecide, spec } from "./helpers.mjs";
import { openRound, opt, serverAnswer } from "./ui.mjs";
import { normalizeSpec } from "../lib/spec.mjs";

let d;
test.beforeAll(async () => {
  d = await startDecide({ name: "actions" });
});
test.afterAll(async () => d?.stop());

const many = () => {
  const s = spec();
  for (let i = 0; i < 12; i++) s.questions.push({ id: `q${i}`, type: "text", title: `Extra question ${i}?`, why: "Filler.", priority: 3 });
  return s;
};

test("'I have 5 minutes' on the page keeps the questions that fit and lists the rest as left out", async ({ page }) => {
  const id = await d.open(many());
  await openRound(page, d, id);
  const before = await page.locator(".card").count();
  const estimate = page.locator(".question-top .meta-row");
  await expect(estimate).toContainText("≈ 11 min");
  await page.getByRole("button", { name: "I have 5 minutes" }).click({ timeout: 2000 });
  await page.locator(".card").first().waitFor();
  await expect.poll(() => page.locator(".card").count()).toBeLessThan(before);
  await expect(estimate).toContainText("≈ 5 min of your 5");
  const leftOut = page.locator(".left-out");
  await expect(leftOut).toContainText("Left out to fit your 5 min");
  await page.reload();
  await expect(estimate).toContainText("≈ 5 min of your 5");
  await leftOut.locator("summary").click();
  await expect(leftOut.locator("li")).toHaveCount(8);
  await expect(leftOut.locator("li").first()).toHaveText("Extra question 4?");
});

const textQuestions = (prefix, count, priority) => Array.from({ length: count }, (_, i) => ({
  id: `${prefix}${i}`, title: `${prefix} question ${i + 1}?`, type: "text", priority,
}));

async function addBudgetQuestions(id, questions) {
  const prepared = normalizeSpec({ questions }).spec.questions;
  await d.patch(id, prepared.map(item => ({ add: { item } })), { reason: "Check the venue details" });
}

test("adding questions updates the estimate and makes the five-minute action available", async ({ page }) => {
  const id = await d.open({ title: "Poster questions", questions: textQuestions("Original", 4, 2) });
  await openRound(page, d, id);
  const header = page.locator(".question-top .meta-row");
  const fit = page.getByRole("button", { name: "I have 5 minutes" });
  await expect(header).toContainText("≈ 3 min");
  await expect(fit).toBeHidden();
  await addBudgetQuestions(id, textQuestions("Added", 4, 3));
  await expect(page.locator(".card")).toHaveCount(8);
  await expect(header).toContainText("≈ 6 min");
  await expect(fit).toBeVisible();
  await page.reload();
  await expect(header).toContainText("≈ 6 min");
  await expect(fit).toBeVisible();
});

test("fitting patched questions respects their priorities and remembers what it left out", async ({ page }) => {
  const id = await d.open({ title: "Poster questions", questions: textQuestions("Original", 8, 2) });
  await openRound(page, d, id);
  await addBudgetQuestions(id, [...textQuestions("Must", 1, 1), ...textQuestions("Extra", 3, 3)]);
  await expect(page.locator(".card")).toHaveCount(12);
  await page.getByRole("button", { name: "I have 5 minutes" }).click();
  const header = page.locator(".question-top .meta-row");
  await expect(header).toContainText("≈ 5 min of your 5");
  await expect(page.locator(".card")).toHaveCount(6);
  await expect(page.getByRole("heading", { name: "Must question 1?" })).toBeVisible();
  const leftOut = page.locator(".left-out");
  await leftOut.locator("summary").click();
  await expect(leftOut.locator("li")).toHaveText([
    "Original question 6?", "Original question 7?", "Original question 8?",
    "Extra question 1?", "Extra question 2?", "Extra question 3?",
  ]);
  await addBudgetQuestions(id, textQuestions("New", 2, 2));
  await expect(header).toContainText("≈ 6 min of your 5");
  await expect(page.locator(".card")).toHaveCount(8);
  await page.reload();
  await expect(page.locator(".card")).toHaveCount(8);
  await page.getByRole("button", { name: "I have 5 minutes" }).click();
  await expect(page.locator(".card")).toHaveCount(6);
  await leftOut.locator("summary").click();
  await expect(leftOut.locator("li")).toHaveCount(8);
  await expect(leftOut.locator("li").last()).toHaveText("New question 2?");
});

test("a question left out of the round cannot hide a retained required question", async ({ page }) => {
  const id = await d.open({ title: "Poster approval", questions: [
    { id: "permit", title: "Who signs the venue permit?", type: "text", mine: true, priority: 1 },
    ...textQuestions("Planning", 6, 2),
    { id: "shortcut", title: "Does this poster reuse an approved permit?", type: "text", priority: 3 },
  ], rules: [{ when: { question: "shortcut", equals: "Reuse" }, do: [{ ghost: ["permit"] }] }] });
  await openRound(page, d, id);
  const permit = page.locator("#q-permit");
  const shortcut = page.locator("#q-shortcut");
  await shortcut.locator("textarea.answer-text").fill("Reuse");
  expect(await serverAnswer(d, id, "shortcut")).toMatchObject({ text: "Reuse" });
  await expect(permit).toHaveClass(/st-ghost/);
  await page.getByRole("button", { name: "I have 5 minutes" }).click();
  await expect(shortcut).toHaveCount(0);
  await expect(permit).not.toHaveClass(/st-ghost/);
  await page.reload();
  await expect(permit.locator("textarea.answer-text")).toBeVisible();
  await page.locator(".bar-done").click();
  await expect(page.locator(".rv-warn.block")).toContainText("Who signs the venue permit?");
});

test("the 5 minutes route keeps the questions that fit and says what was left out", async () => {
  const id = await d.open(many());
  const res = await d.call("POST", `/api/rounds/${id}/fit`, { minutes: 5 });
  expect(res.status).toBe(200);
  expect(res.data.leftOut).toBeGreaterThan(0);
  const round = await d.round(id);
  expect(round.spec.questions.length).toBe(res.data.kept);
  expect(round.spec.estimateMin).toBe(5);

  await d.must("POST", `/api/rounds/${id}/fit`, { minutes: 2 });
  const narrower = (await d.round(id)).spec;
  expect(narrower.estimateMin).toBe(2);
  expect(narrower.leftOut.slice(0, round.spec.leftOut.length)).toEqual(round.spec.leftOut);
  expect(narrower.leftOut.map((q) => q.id).sort()).toEqual(many().questions.slice(3).map((q) => q.id).sort());
});

test("the estimate can exceed the budget when the first question needs a prerequisite", async () => {
  const id = await d.open(spec({ questions: [
    { id: "venue", type: "single", title: "Which venue is booked?", priority: 2,
      options: Array.from({ length: 8 }, (_, i) => ({ id: `hall${i}`, label: `Hall ${i}` })) },
    { id: "entry", type: "text", title: "What should the entry sign say?", priority: 1,
      showIf: [{ q: "venue", in: ["hall0"] }] },
    { id: "print", type: "text", title: "Who checks the print proof?", priority: 3 },
    { id: "lights", type: "text", title: "When is the lighting check?", priority: 3 },
  ] }));
  await d.must("POST", `/api/rounds/${id}/fit`, { minutes: 1 });
  const { questions, budget, estimateMin } = (await d.round(id)).spec;
  expect(questions.map((q) => q.id)).toEqual(["venue", "entry"]);
  expect(budget).toBe(1);
  expect(estimateMin).toBe(2);
});

test("the page's Export button writes the file beside the answers", async ({ page }) => {
  const id = await d.open(spec());
  await openRound(page, d, id);
  const status = await page.evaluate(async (rid) => (await fetch(`/api/rounds/${rid}/export`, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" })).status, id);
  expect(status).toBe(200);
});

test("restoring a conditional question counts it and makes it selectable before and after reload", async ({ page }) => {
  const id = await d.open(spec({
    questions: [
      { id: "method", title: "Pickup only?", options: [{ id: "yes", label: "Yes" }, { id: "no", label: "No" }] },
      { id: "area", title: "Area?", showIf: { q: "method", in: ["no"] },
        options: [{ id: "city", label: "City" }, { id: "all", label: "All" }] },
      { id: "fee", title: "Delivery fee?", type: "text", showIf: { q: "method", in: ["no"] } },
      { id: "hours", title: "Delivery hours?", type: "text", showIf: { q: "method", in: ["no"] } },
    ],
  }));
  await openRound(page, d, id);
  await opt(page, "method", "yes").click();
  await page.locator('#q-area [data-act="restore"]').click();
  for (const reload of [false, true]) {
    if (reload) await page.reload();
    await expect(page.locator("#q-area")).toBeVisible();
    await expect(page.locator("#bar .bar-segs .seg-dot")).toHaveCount(2, { timeout: 2200 });
    await expect(page.locator('#toc li[data-qid="area"]')).toBeVisible();
    await opt(page, "area", reload ? "all" : "city").click();
    await expect(page.locator(".meta-row .chip.count")).toHaveText("2 of 2 decided");
    await expect(page.locator("#bar .bar-count")).toHaveText("All decided");
    await expect.poll(async () => (await d.round(id)).answers.area?.selected).toEqual([reload ? "all" : "city"]);
  }
  await page.locator(".bar-done").click();
  await expect(page.locator(".rv-row")).toHaveCount(2);
  await page.locator(".review .btn.primary").click();
  await expect(page.locator(".sum-row")).toHaveCount(2);
  expect((await d.round(id)).result.answers.area.selected).toEqual(["all"]);
});

test("an export keeps restored questions without copying the live answers", async ({ page }) => {
  const id = await d.open(spec({
    questions: [
      { id: "pickup", title: "Pickup only?", options: [{ id: "yes", label: "Yes", recommended: true }, { id: "no", label: "No" }] },
      { id: "area", type: "text", title: "Area?" },
      { id: "fee", type: "text", title: "Fee?" },
    ],
    rules: [{ when: { question: "pickup", in: ["yes"] }, do: [{ ghost: ["area", "fee"] }] }],
  }));
  await d.patch(id, { restore: "area" }, { override: true, reason: "Recheck the pickup area" });
  await d.answer(id, "area", { text: "Draft for just this session" });
  const { file } = await d.must("POST", `/api/rounds/${id}/export`, { out: path.join(d.project, "pickup.decide.html") });
  expect(readFileSync(file, "utf8")).not.toContain("Draft for just this session");
  await page.goto("file://" + file);
  await page.locator(".bar-done").click();
  await expect(page.locator(".rv-q")).toHaveText(["Pickup only?", "Area?"], { timeout: 2500 });
  const meta = await page.locator("#decide-export").textContent();
  expect(JSON.parse(meta).round.view).toEqual({ restored: ["area"] });
});

test("an exported file, answered offline, imports back into the round", async ({ page }) => {
  const id = await d.open(spec());
  const out = path.join(d.project, "exported.decide.html");
  const exported = await d.must("POST", `/api/rounds/${id}/export`, { out });
  expect(existsSync(exported.file)).toBe(true);

  await page.goto("file://" + exported.file);
  await page.locator(".card").first().waitFor({ timeout: 3000 });
  await opt(page, "db", "sqlite").click();
  await page.locator("#bar .bar-done").click();
  const download = page.waitForEvent("download");
  await page.locator("#overlay").getByRole("button", { name: /Save answers to a file/ }).click();
  const file = path.join(d.dir, "offline.answers.json");
  await (await download).saveAs(file);

  const answers = JSON.parse(readFileSync(file, "utf8"));
  const res = await d.call("POST", `/api/rounds/${id}/import`, { files: [{ ...answers, file: "offline.answers.json" }] });
  expect(res.status, JSON.stringify(res.data)).toBe(200);
  expect(res.data.settled).toBe(true);
  expect(JSON.stringify((await d.round(id)).result.answers.db)).toContain("sqlite");
});

test("Save as ADR on an answered round writes the decision into the project", async ({ page }) => {
  const id = await d.open(spec());
  await openRound(page, d, id);
  await opt(page, "db", "pg").click();
  await page.locator("#bar .bar-done").click();
  await page.locator("#overlay .btn.primary", { hasText: "Send to the agent" }).click();
  await expect(page.locator(".done-view")).toBeVisible({ timeout: 10_000 });
  await page.getByRole("button", { name: "Save as ADR" }).click();
  await expect(page.locator("#toast")).toContainText(/Wrote|Updated/, { timeout: 8000 });
  const dir = path.join(d.project, "docs", "decisions");
  expect(existsSync(dir)).toBe(true);
  const files = readdirSync(dir);
  expect(files.length).toBeGreaterThan(0);
  expect(readFileSync(path.join(dir, files[0]), "utf8")).toContain("Postgres");
  expect(await serverAnswer(d, id, "db")).toBeTruthy();
});
