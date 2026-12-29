import { test, expect } from "@playwright/test";
import { startDecide, spec } from "./helpers.mjs";
import { card, clickAfterLayout, openMoreActions, openRound, opt, serverAnswer, until } from "./ui.mjs";

let d;
test.beforeAll(async () => {
  d = await startDecide({ name: "question" });
});
test.afterAll(async () => d?.stop());

const rich = () =>
  spec({
    questions: [
      {
        id: "db",
        type: "single",
        title: "Which database?",
        why: "It decides the storage layer.",
        more: "Longer text about the databases, shown only on request.",
        options: [
          { id: "pg", label: "Postgres", recommended: true, reason: { text: "Fits the load.", evidence: "measured", source: "bench.md" }, then: "Runs in a container.", pros: [{ text: "Fast reads", evidence: "estimate" }], cons: ["More to run"] },
          { id: "sqlite", label: "SQLite", then: "One file." },
        ],
      },
      {
        id: "mode",
        type: "single",
        title: "Which mode?",
        why: "Sets the default.",
        options: [{ id: "a", label: "Mode A", then: "Starts quiet." }, { id: "b", label: "Mode B", then: "Starts loud." }],
      },
    ],
  });

test("the why line, then, one badge and a folded more", async ({ page }) => {
  const id = await d.open(rich());
  await openRound(page, d, id);
  await expect(card(page, "db").locator(".q-why")).toHaveText("It decides the storage layer.");
  await expect(opt(page, "db", "pg").locator(".opt-then")).toHaveText("Runs in a container.");
  // One badge per option at rest.
  expect(await opt(page, "db", "pg").locator(".badge").count()).toBe(1);
  const more = card(page, "db").locator(".q-more-text");
  await expect(more).toBeHidden();
  await card(page, "db").locator(".more-toggle").click();
  await expect(more).toBeVisible();
  await expect(more).toContainText("Longer text");
});

test("evidence labels sit beside the reason, the pros and the cons", async ({ page }) => {
  const id = await d.open(rich());
  await openRound(page, d, id);
  await expect(opt(page, "db", "pg").locator(".ev.ev-measured")).toHaveText("measured");
  await expect(opt(page, "db", "pg").locator(".ev.ev-estimate")).toHaveText("estimate");
});

test("the footer shows the everyday controls and reveals the rare actions on demand", async ({ page }) => {
  const id = await d.open(rich(), { live: true });
  await openRound(page, d, id);
  const footer = card(page, "db").locator(".actions");
  const more = footer.getByRole("button", { name: "More actions" });
  await expect(footer.getByRole("button")).toHaveText(["Ask the agent", "Note", "Own option", "More actions"]);
  await opt(page, "db", "pg").click();
  await expect(opt(page, "db", "pg")).toHaveAttribute("aria-checked", "true");
  await more.press("Enter");
  await expect(more).toHaveAttribute("aria-expanded", "true");
  await expect(footer.getByRole("button")).toHaveText([
    "Ask the agent", "Note", "Own option", "More actions", "Yes, but…", "None, suggest others", "Later", "File", "Agent decides", "Skip",
  ]);
  const skip = footer.getByRole("button", { name: "Skip", exact: true });
  await clickAfterLayout(skip, footer);
  await expect(skip).toHaveAttribute("aria-pressed", "true");
  await skip.press("Escape");
  await expect(more).toBeFocused();
  await expect(more).toHaveAttribute("aria-expanded", "false");
  await expect(footer.getByText("Skipped", { exact: true })).toBeVisible();
  await expect(skip).toBeHidden();
});

for (const count of [1, 2]) {
  test(`More actions can replace a multi-choice selection with ${count} recommended options`, async ({ page }) => {
    const s = spec();
    for (const option of s.questions[1].options.slice(0, count)) option.recommended = true;
    const id = await d.open(s);
    await openRound(page, d, id);
    const tabs = card(page, "tabs");
    const rec = tabs.locator('[data-act="rec"]');
    await expect(rec).toBeHidden();
    await opt(page, "tabs", "admin").click();
    await openMoreActions(tabs);
    // it picks an answer, so it waits among the ready answers and not under "No answer"
    await expect(tabs.getByRole("group", { name: "Ready answers" }).locator('[data-act="rec"]')).toBeVisible();
    await expect(tabs.getByRole("group", { name: "No answer" }).locator('[data-act="rec"]')).toHaveCount(0);
    await rec.click();
    await expect(tabs.locator('.opt[aria-checked="true"]')).toHaveCount(count);
    await expect(opt(page, "tabs", "home")).toHaveAttribute("aria-checked", "true");
    await expect(opt(page, "tabs", "admin")).toHaveAttribute("aria-checked", "false");
  });
}

test("a picked option saves and the 'yes, but' condition rides with it", async ({ page }) => {
  const id = await d.open(rich());
  await openRound(page, d, id);
  await opt(page, "db", "sqlite").click();
  await openMoreActions(card(page, "db"));
  await card(page, "db").locator('[data-quick="yes"]').click();
  await card(page, "db").locator(".quick-input").fill("only for the demo");
  await card(page, "db").locator(".quick-save").click();
  const a = await until(async () => {
    const x = (await d.answers(id)).db;
    return x?.condition ? x : null;
  });
  expect(a.selected).toEqual(["sqlite"]);
  expect(a.condition).toBe("only for the demo");
});

test("'none, suggest others' saves a flag and 'later' keeps a revisit text", async ({ page }) => {
  const id = await d.open(rich());
  await openRound(page, d, id);
  await openMoreActions(card(page, "mode"));
  await card(page, "mode").locator('[data-quick="none"]').click();
  await card(page, "mode").locator(".quick-input").fill("something quieter");
  await card(page, "mode").locator(".quick-save").click();
  const none = await until(async () => {
    const x = (await d.answers(id)).mode;
    return x?.flag === "none" ? x : null;
  });
  expect(none.note).toBe("something quieter");

  await openMoreActions(card(page, "db"));
  await card(page, "db").locator('[data-quick="later"]').click();
  await card(page, "db").locator(".quick-input").fill("after the audit");
  await card(page, "db").locator(".quick-save").click();
  const later = await until(async () => {
    const x = (await d.answers(id)).db;
    return x?.flag === "later" ? x : null;
  });
  expect(later.revisit).toBe("after the audit");
});

test("Own option and a note sit in the row under the question, not behind More, and are saved with the answer", async ({ page }) => {
  const id = await d.open(rich());
  await openRound(page, d, id);
  const row = card(page, "mode").locator(".action-row");
  await expect(row.locator('[data-act="note"]')).toBeVisible();
  await expect(row.locator('[data-act="other"]')).toBeVisible();
  await expect(card(page, "mode").locator(".action-panel")).toBeHidden();
  await expect(card(page, "mode").locator('.action-panel [data-act="file"]')).toHaveCount(1);
  await card(page, "mode").locator('[data-act="other"]').click();
  await card(page, "mode").locator(".other-input").fill("Mode C");
  await card(page, "mode").locator('[data-act="note"]').click();
  await card(page, "mode").locator("textarea.note").fill("Because of the pilot.");
  const a = await until(async () => {
    const x = (await d.answers(id)).mode;
    return x?.other && x?.note ? x : null;
  });
  expect(a.other).toBe("Mode C");
  expect(a.note).toBe("Because of the pilot.");
  expect(await serverAnswer(d, id, "mode")).toBeTruthy();
});

test("Yes, but keeps the whole answer across a reload", async ({ page }) => {
  const id = await d.open(rich());
  await openRound(page, d, id);
  const c = card(page, "db");
  await opt(page, "db", "pg").click();
  await c.locator('[data-act="note"]').click();
  await c.locator(".note-wrap textarea").fill("Retain the backups.");
  await openMoreActions(c);
  await clickAfterLayout(c.locator('[data-quick="yes"]'), c.locator(".actions"));
  await c.locator(".quick-input").fill("only in staging");
  await c.locator(".quick-save").click();
  await expect(page.locator(".bar-save")).toHaveAttribute("data-status", "saved");
  await page.reload();
  await expect(c.locator(".quick-state")).toContainText("only in staging");
  await expect(c.locator(".note-wrap textarea")).toHaveValue("Retain the backups.", { timeout: 1500 });
});

test("replacing Later with a pick also replaces it in the agent's result", async ({ page }) => {
  const id = await d.open(rich());
  await openRound(page, d, id);
  const c = card(page, "db");
  await openMoreActions(c);
  await c.locator('[data-quick="later"]').click();
  await c.locator(".quick-input").fill("next week");
  await c.locator(".quick-save").click();
  await opt(page, "db", "sqlite").click();
  await page.locator(".bar-done").click();
  await page.locator("#overlay .btn.primary").click();
  await expect(page.locator(".done-view")).toBeVisible();
  expect((await d.round(id)).result.answers.db).toEqual({ selected: ["sqlite"] });
});

test("compare a different pair and choose on a phone", async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 812 });
  const s = rich();
  s.questions[0].options.push({ id: "duck", label: "DuckDB", then: "For analysis.", metrics: { Size: "5 MB" } });
  const id = await d.open(s);
  await openRound(page, d, id);
  const c = card(page, "db");
  await c.locator(".option-compare").click();
  const panel = page.getByRole("dialog");
  await panel.getByLabel("Right option").selectOption("duck");
  await expect(panel).toContainText("For analysis.");
  await expect(panel).toContainText("5 MB");
  await expect(panel).toContainText("measured");
  expect(await panel.locator(".pair-heads").evaluate(el => el.scrollHeight <= el.clientHeight + 1)).toBe(true);
  await panel.getByRole("button", { name: /Choose.*DuckDB/ }).click();
  await expect(panel).toBeHidden();
  await expect(opt(page, "db", "duck")).toHaveAttribute("aria-checked", "true");
  expect((await serverAnswer(d, id, "db")).selected).toEqual(["duck"]);
});

test("a live change invalidates a comparison without sending an outdated choice", async ({ page }) => {
  const id = await d.open(rich());
  await openRound(page, d, id);
  await card(page, "db").locator(".option-compare").click();
  await expect(page.locator(".pair")).toBeVisible();
  await d.patch(id, { set: { id: "db", title: "Which test database?" } }, { reason: "Test only" });
  await expect(page.locator(".pair")).toBeHidden();
  await expect(card(page, "db").locator(".q-title")).toHaveText("Which test database?");
  expect((await d.answers(id)).db).toBeUndefined();
});

test("search jumps to a note, filters to unresolved decisions, and ignores a ghost", async ({ page }) => {
  const id = await d.open(spec());
  await openRound(page, d, id);
  await opt(page, "db", "pg").click();
  await card(page, "db").locator('[data-act="note"]').click();
  await card(page, "db").locator(".note-wrap textarea").fill("Keep backups");
  await page.keyboard.press("Control+k");
  const search = page.locator(".jump-query");
  await expect(search).toBeFocused();
  await search.fill("BACKUPS");
  await expect(page.locator(".jump-item")).toHaveCount(1);
  await search.press("Enter");
  await expect(card(page, "db")).toBeFocused();
  await page.locator(".bar-count").click();
  await page.locator('[data-filter="open"]').click();
  await expect(page.locator(".jump-item")).toHaveCount(2);
  await d.patch(id, { ghost: "tabs" }, { reason: "Out of scope" });
  await expect(page.locator(".jump-item")).toHaveCount(1);
  await page.locator(".jump-item").click();
  await expect(card(page, "name")).toBeFocused();
});

test("without live replies the help icon marks an explanation request for submission", async ({ page }) => {
  const id = await d.open(rich());
  await openRound(page, d, id);
  const c = card(page, "db");
  await c.locator(".q-explain").click();
  await expect(c.locator(".ask-later")).toBeVisible();
  await expect(c.locator(".note-wrap textarea")).toBeFocused();
  await c.locator(".note-wrap textarea").fill("Explain container costs");
  await page.locator(".bar-done").click();
  await page.locator("#overlay .btn.primary").click();
  await expect(page.locator(".done-view")).toBeVisible();
  expect((await d.round(id)).result.answers.db).toMatchObject({ flag: "explain", note: "Explain container costs" });
});

test("taking back None drops its reason and keeps an independent note", async ({ page }) => {
  const id = await d.open(rich());
  await openRound(page, d, id);
  const c = card(page, "db");
  await c.locator('[data-act="note"]').click();
  await c.locator("textarea.note").fill("Keep backups");
  await openMoreActions(c);
  await c.locator('[data-quick="none"]').click();
  await c.locator(".quick-input").fill("Try another database");
  await clickAfterLayout(c.locator(".quick-save"), c.locator(".quick-panel"));
  await expect(c.locator(".quick-state")).toContainText("Try another database");
  await expect(page.locator(".bar-save")).toHaveAttribute("data-status", "saved");
  await page.reload();
  await c.locator(".quick-state").click();
  await expect(c.locator(".quick-input")).toHaveValue("Try another database");
  await c.locator(".quick-undo").click();
  await opt(page, "db", "pg").click();
  await page.locator(".bar-done").click();
  await page.locator("#overlay .btn.primary").click();
  await expect(page.locator(".done-view")).toBeVisible();
  expect((await d.round(id)).result.answers.db).toEqual({ selected: ["pg"], note: "Keep backups" });
});

test("comparison opens the latest options after a patch while writing a question", async ({ page }) => {
  const id = await d.open(rich(), { live: true });
  await openRound(page, d, id);
  const c = card(page, "db");
  await c.locator(".q-explain").click();
  await c.locator(".ask-input").fill("What about backups?");
  const original = await c.locator(".ask-input").elementHandle();
  await d.patch(id, { set: { id: "db", title: "Production database?" } }, { reason: "New scope" });
  await expect(c.locator(".q-state")).toContainText("Changed");
  await expect(c.locator(".q-title")).toHaveText("Production database?", { timeout: 1000 });
  expect(await original.evaluate(el => el === document.activeElement)).toBe(true);
  await c.locator(".option-compare").click();
  await expect(page.locator(".pair-title")).toContainText("Production database?", { timeout: 1500 });
  await page.keyboard.press("Escape");
  await expect(c.locator(".q-title")).toHaveText("Production database?");
  await expect(c.locator(".ask-input")).toHaveValue("What about backups?");
});

test("a condition stays with the choice it describes when comparing, switching back and picking another", async ({ page }) => {
  const id = await d.open(rich());
  await openRound(page, d, id);
  const c = card(page, "db");
  await opt(page, "db", "pg").click();
  await openMoreActions(c);
  await clickAfterLayout(c.locator('[data-quick="yes"]'), c.locator(".actions"));
  await c.locator(".quick-input").fill("Back up the Postgres cluster");
  await c.locator(".quick-save").click();
  await c.locator(".option-compare").click();
  await page.getByRole("button", { name: /Choose.*SQLite/ }).click();
  await expect(opt(page, "db", "sqlite")).toHaveAttribute("aria-checked", "true");
  await expect(c.locator(".quick-state")).toBeHidden({ timeout: 1200 });
  await expect(page.locator(".bar-save")).toHaveAttribute("data-status", "saved");
  await page.reload();
  await expect(opt(page, "db", "sqlite")).toHaveAttribute("aria-checked", "true");
  await page.keyboard.press("r");
  await expect(c.locator(".quick-state")).toContainText("Postgres cluster", { timeout: 1500 });
  await opt(page, "db", "sqlite").click();
  await page.locator(".bar-done").click();
  await expect(page.locator("#overlay")).not.toContainText("Postgres cluster");
  await page.locator("#overlay .btn.primary").click();
  await expect(page.locator(".done-view")).toBeVisible();
  expect((await d.round(id)).result.answers.db).toEqual({ selected: ["sqlite"] });
});

test("Done brings an unfinished condition back before it can send an old answer", async ({ page }) => {
  const id = await d.open(rich());
  await openRound(page, d, id);
  const c = card(page, "db");
  await opt(page, "db", "pg").click();
  await openMoreActions(c);
  await clickAfterLayout(c.locator('[data-quick="yes"]'), c.locator(".actions"));
  const field = c.locator(".quick-input");
  await field.fill("Only in staging");
  await field.press("Enter");
  const state = c.locator(".quick-state");
  await clickAfterLayout(state, state);
  await field.fill("After migration");
  await state.click();
  await expect(field).toHaveValue("After migration", { timeout: 1000 });
  await page.locator(".bar-done").click();
  await expect(field).toBeFocused({ timeout: 1200 });
  await expect(page.locator("#overlay .review")).toHaveCount(0);
  await page.reload();
  await expect(field).toBeVisible({ timeout: 1500 });
  await expect(field).toHaveValue("After migration");
  await field.press("Enter");
  await page.reload();
  await expect(field).toBeHidden();
  await expect(c.locator(".quick-state")).toContainText("After migration");
  await page.locator(".bar-done").click();
  await expect(page.locator("#overlay")).toContainText("After migration");
});

test("a deferred decision draft survives changing rounds and can be discarded", async ({ page }) => {
  const id = await d.open(rich());
  await openRound(page, d, id);
  const c = card(page, "db");
  await openMoreActions(c);
  await c.locator('[data-quick="later"]').click();
  const field = c.locator(".quick-input");
  await field.fill("After deployment");
  await openRound(page, d, await d.open(rich()));
  await expect(field).toBeHidden();
  await openRound(page, d, id);
  await expect(field).toHaveValue("After deployment", { timeout: 1200 });
  await field.press("Escape");
  await page.reload();
  await expect(c).toBeVisible();
  await expect(field).toBeHidden();
  await page.locator(".bar-done").click();
  await expect(page.locator("#overlay .review")).toBeVisible();
});

test("the diagram in a question renders and opens at full size in a sandboxed frame", async ({ page }) => {
  const input = rich();
  input.questions[0].mermaid = "flowchart LR\n  A[Collect] --> B[Save]";
  const id = await d.open(input);
  await openRound(page, d, id);
  const c = card(page, "db");
  const frame = c.locator("iframe.diagram-frame");
  await expect(frame).toHaveAttribute("sandbox", "allow-scripts");
  await expect(c.locator(".diagram-hit")).toBeVisible({ timeout: 5000 });
  await c.locator(".diagram-hit").click();
  await expect(page.locator("#lightbox img").first()).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.locator("#lightbox")).toBeHidden();
});

test("on a phone More brings its actions above the fixed answer bar", async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 690 });
  const id = await d.open(rich());
  await openRound(page, d, id);
  const c = card(page, "db");
  await c.locator(".action-more").evaluate(b => {
    const bottom = document.querySelector("#bar").getBoundingClientRect().top;
    window.scrollBy({top: b.getBoundingClientRect().bottom - bottom + 12, behavior: "instant"});
  });
  await openMoreActions(c);
  const fits = () => c.locator(".action-panel").evaluate(p => {
    const b = p.getBoundingClientRect();
    return b.top >= 0 && b.bottom <= document.querySelector("#bar").getBoundingClientRect().top;
  });
  await expect.poll(fits, { timeout: 1500 }).toBe(true);
});

test("two unfinished conditions stay separate while comparing options", async ({ page }) => {
  const id = await d.open(rich());
  await openRound(page, d, id);
  const c = card(page, "db");
  const input = c.locator(".quick-input");
  for (const [option, text] of [["pg", "After the migration"], ["sqlite", "Only on this device"]]) {
    await opt(page, "db", option).click();
    if (await c.locator('.action-more[aria-expanded="false"]').count()) await openMoreActions(c);
    await clickAfterLayout(c.locator('[data-quick="yes"]'), c.locator(".actions"));
    await expect(input).toHaveValue("");
    await input.fill(text);
  }
  await opt(page, "db", "pg").click();
  await expect(input).toBeVisible({ timeout: 1500 });
  await expect(input).toHaveValue("After the migration");
  await input.press("Escape");
  await opt(page, "db", "sqlite").click();
  await expect(input).toHaveValue("Only on this device");
  await input.press("Enter");
  await opt(page, "db", "pg").click();
  await expect(input).toBeHidden();
  await expect(c.locator(".quick-state")).toBeHidden();
});

test("review, receipt and agent agree when only some questions have recommendations", async ({ page }) => {
  const id = await d.open(spec());
  await page.goto(d.url(id).replace("/#", "/?lang=ru#"));
  await page.locator(".bar-done").click();
  const review = page.locator("#overlay .review");
  await expect(review.locator(".rv-fill")).toContainText("Доверить агенту", { timeout: 1500 });
  await expect(review.locator(".rv-a").first()).toContainText("Postgres");
  await expect(review.locator(".rv-a").last()).toContainText("решит агент");
  await review.locator('[value="skip"]').check();
  await expect(review.locator(".rv-a").last()).toContainText("без ответа");
  await review.locator('[value="recommend"]').check();
  await review.locator(".btn.primary").click();
  await expect(page.locator(".sum-a").last()).toHaveText("Решает агент");
  await expect(page.locator(".sum-a").first()).toContainText("Postgres");
  expect((await d.round(id)).result.digest).toMatch(/\[name\].*up to the agent/);
});

test("the send shortcut stays visible beside the buttons on a scrolled confirmation", async ({ page }) => {
  const id = await d.open(spec());
  await page.setViewportSize({ width: 1154, height: 480 });
  await page.goto(d.url(id).replace("/#", "/?lang=ru#"));
  await page.locator(".bar-done").click();
  const dialog = page.locator("#overlay .modal");
  await dialog.evaluate(el => { el.scrollTop = el.scrollHeight; });
  await expect.poll(() => dialog.locator(".modal-hint").evaluate(el => {
    const rect = el.getBoundingClientRect();
    return el.contains(document.elementFromPoint(rect.right - 10, rect.top + rect.height / 2));
  }), { timeout: 1500 }).toBe(true);
  await page.setViewportSize({ width: 320, height: 680 });
  await expect(dialog.locator(".modal-hint")).toBeHidden();
  await expect(dialog.locator(".btn.primary")).toBeInViewport({ ratio: 1 });
  expect(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
});
