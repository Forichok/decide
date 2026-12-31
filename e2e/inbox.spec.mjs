import { test, expect } from "@playwright/test";
import { startDecide, spec } from "./helpers.mjs";
import { openRound, opt } from "./ui.mjs";

// The rail is a column beside the page from 1420 px; each test gets a server of its own so the rows are its own.
test.use({ viewport: { width: 1500, height: 900 } });
let d;
test.beforeEach(async () => {
  d = await startDecide({ name: "inbox" });
});
test.afterEach(async () => d?.stop());

const named = (title, extra = {}) => spec({ title, ...extra });

const routedTest = test.extend({ serviceWorkers: "block" });
for (const late of ["round refresh", "submit response"]) {
  routedTest(`the journal stays open when a late ${late} arrives`, async ({ page }) => {
    const id = await d.open(named("Publishing", { questions: [{ id: "limit", title: "Word limit", type: "text" }] }));
    await openRound(page, d, id);
    // Either the state stream or the submission itself can bring the result first.
    const submitting = late === "submit response";
    const path = `/api/rounds/${id}`;
    const url = d.origin + path + (submitting ? "/submit" : "");
    let hold;
    const pending = new Promise(resolve => { hold = resolve; });
    await page.route(url, route => hold(route), { times: 1 });
    if (submitting) {
      await page.locator(".answer-text").fill("80 words");
      await page.locator(".bar-done").click();
      await page.locator("#overlay .btn.primary").click();
    } else {
      await d.must("POST", path + "/submit", { answers: { limit: { text: "80 words" } } });
    }
    const route = await pending;
    const response = await route.fetch();
    expect(response.ok()).toBe(true);
    if (submitting) await expect(page.locator(".sum-a")).toContainText("80 words");
    await page.locator(".jr-btn").click();
    await expect(page.locator(".jp-digest")).toHaveCount(1);
    const received = page.waitForResponse(url);
    await route.fulfill({ response });
    await (await received).finished();
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    expect(await page.locator("#main").getAttribute("data-screen")).toBe("journal");
    await expect(page).toHaveURL(/#journal$/);
  });
}

test("the rail lists every waiting round with project, title and progress", async ({ page }) => {
  const a = await d.open(named("First round"));
  await d.open(named("Second round"));
  await openRound(page, d, a);
  const rail = page.locator("#rail");
  await expect(rail.locator(".ib-item")).toHaveCount(2, { timeout: 10_000 });
  await expect(rail.locator(".ib-name", { hasText: "Second round" })).toBeVisible();
  await expect(rail.locator(".ib-item.current .ib-name")).toHaveText("First round");
  await expect(rail.locator(".ib-count").first()).toContainText("0 of 3 answered");
  await expect(rail.locator(".ib-project").first()).toHaveText("project");
});

test("a round opened later appears in the rail without a new tab", async ({ page, context }) => {
  const a = await d.open(named("Base round"));
  await openRound(page, d, a);
  const before = await page.locator("#rail .ib-item").count();
  const pagesBefore = context.pages().length;
  await d.open(named("Late round"));
  await expect(page.locator("#rail .ib-item")).toHaveCount(before + 1, { timeout: 10_000 });
  await expect(page.locator("#rail .ib-name", { hasText: "Late round" })).toBeVisible();
  expect(context.pages().length).toBe(pagesBefore);
});

test("high stakes come first in the order of the rail", async ({ page }) => {
  const calm = await d.open(named("Calm order round"));
  const hot = await d.open(
    named("High stakes order round", {
      questions: [{ id: "k", type: "single", title: "Drop the table?", why: "Data.", stakes: "high", reversible: false, options: [{ id: "y", label: "Yes", then: "Gone." }, { id: "n", label: "No", then: "Kept." }] }],
    }),
  );
  await openRound(page, d, calm);
  const names = await page.locator("#rail .ib-name").allTextContents();
  expect(names.indexOf("High stakes order round")).toBeLessThan(names.indexOf("Calm order round"));
  expect(hot).toBeTruthy();
});

test("dismiss takes a round out of the rail after one confirmation", async ({ page }) => {
  const keep = await d.open(named("Dismiss keeper"));
  await d.open(named("Dismiss victim"));
  await openRound(page, d, keep);
  const row = page.locator("#rail .ib-item", { hasText: "Dismiss victim" });
  await row.hover();
  await row.locator(".ib-x").click();
  await expect(row.locator(".ib-x")).toContainText("Dismiss?");
  await row.locator(".ib-x").click();
  await expect(page.locator("#rail .ib-item", { hasText: "Dismiss victim" })).toHaveCount(0, { timeout: 8000 });
});

test("after Done the page offers the next round and the tab does not close itself", async ({ page }) => {
  const first = await d.open(named("Done first"));
  await d.open(named("Done next"));
  await openRound(page, d, first);
  await opt(page, "db", "pg").click();
  await page.locator("#bar .bar-done").click();
  await page.locator("#overlay .btn.primary", { hasText: "Send to the agent" }).click();
  await expect(page.locator(".next-row")).toContainText("Done next", { timeout: 10_000 });
  expect(page.isClosed()).toBe(false);
});

async function finishLastRound(page) {
  const id = await d.open(named("Last round"));
  // A tab launched by the OS starts on the round URL, with no opener or earlier history.
  await page.evaluate(url => location.replace(url), d.url(id));
  await expect(page.locator(".card").first()).toBeVisible();
  expect(await page.evaluate(() => [!!window.opener, history.length])).toEqual([false, 1]);
  await opt(page, "db", "pg").click();
  await page.locator("#bar .bar-done").click();
  await page.locator("#overlay .btn.primary", { hasText: "Send to the agent" }).click();
  await expect(page.locator(".done-card")).toBeVisible();
  const final = await d.next(id);
  expect(final.kind).toBe("final");
  await d.ack(id, final.seq);
  const countdown = page.locator(".next-count");
  await expect(countdown).toContainText("10");
  return countdown;
}

test("the last delivered round closes its tab after ten seconds", async ({ page }) => {
  await finishLastRound(page);
  await expect(page.locator(".next-count")).toContainText("1 s", { timeout: 12_000 });
  await page.waitForEvent("close", { timeout: 3000 });
});

test("editing a rule on the result cancels the close countdown", async ({ page }) => {
  const countdown = await finishLastRound(page);
  await page.getByRole("button", { name: "Always ask me" }).first().click();
  const draft = page.locator("textarea.rule-input");
  await draft.fill("Keep this rule for later");
  await expect(countdown).toHaveCount(0);
  await page.clock.install();
  await page.clock.runFor(11_000);
  await expect(draft).toHaveValue("Keep this rule for later");
});

test("a new round during the close countdown opens in the same tab", async ({ page }) => {
  const countdown = await finishLastRound(page);
  const next = await d.open(named("One more round"));
  await expect(countdown).toHaveText(/Opens in/);
  await expect(page).toHaveURL(d.url(next), { timeout: 10_000 });
  await expect(page.locator("#q-db")).toBeVisible();
});

test("the inbox explains the blocked step and distinguishes saved, acknowledged and reported",async ({page})=>{
  const low=await d.open(named("Earlier"));
  const id=await d.open(named("Publish",{blockedStep:"Implement publishing",task:"Field notes"}));
  await openRound(page,d,id);
  await expect(page.locator("#rail .ib-item").first()).toContainText("Implement publishing");
  await opt(page,"db","pg").click();
  await page.locator("#bar .bar-done").click();
  await page.locator("#overlay .btn.primary",{hasText:"Send to the agent"}).click();
  const status=page.locator(".done-card .receipt");
  await expect(status).toHaveAttribute("data-stage","saved");
  const final=await d.next(id);
  expect(final.kind).toBe("final");
  await expect(status).toHaveAttribute("data-stage","saved");
  await d.ack(id,final.seq);
  await expect(status).toHaveAttribute("data-stage","received");
  await d.must("POST","/api/rounds/"+id+"/report",{text:"Draft saved",version:"local-4",check:"81 words"});
  await expect(status).toHaveAttribute("data-stage","reported");
  await expect(status).toContainText("Draft saved");
  await page.goto(d.origin+"/#journal");
  await expect(page.locator(".jp-item .receipt")).toContainText("local-4");
  await expect(page.locator(".jp-item .receipt")).toContainText("81 words");
  await d.must("POST","/api/rounds/"+low+"/cancel",{});
});

test("delivery and inbox updates leave the result open for reading", async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 375, height: 812 });
  const id = await d.open(named("Result to read"));
  const next = await d.open(named("Next in line"));
  await d.open(named("Also waiting"));
  await page.clock.install();
  await openRound(page, d, id);
  await opt(page, "db", "pg").click();
  await page.locator("#final textarea").fill("Keep the test database separate.\n".repeat(16));
  await page.locator("#bar .bar-done").click();
  await page.locator("#overlay .btn.primary", { hasText: "Send to the agent" }).click();

  const status = page.locator(".done-card .receipt");
  const raw = page.locator(".sum-raw");
  const rawToggle = raw.locator("summary");
  await expect(status).toHaveAttribute("data-stage", "saved");
  await rawToggle.focus();
  await rawToggle.press("Enter");
  const digest = raw.locator("pre");
  await expect(digest).toBeVisible();
  await rawToggle.evaluate((el) => el.scrollIntoView({ block: "start", behavior: "instant" }));
  const before = await rawToggle.boundingBox();
  expect(await page.evaluate(() => scrollY)).toBeGreaterThan(300);
  await digest.evaluate((el) => {
    const selection = getSelection();
    selection.setBaseAndExtent(el.firstChild, 0, el.firstChild, 15);
  });
  const selected = await page.evaluate(() => getSelection().toString());
  expect(selected).toHaveLength(15);
  const final = await d.next(id);
  expect(final.kind).toBe("final");
  expect((await d.ack(id, final.seq)).ok).toBe(true);
  await expect(status).toHaveAttribute("data-stage", "received");
  await expect(raw).toHaveAttribute("open", "");
  await expect(rawToggle).toBeFocused();
  expect(await page.evaluate(() => getSelection().toString())).toBe(selected);
  await expect.poll(async () => Math.abs((await rawToggle.boundingBox()).y - before.y)).toBeLessThan(3);
  await expect(page.locator(".next-count")).toHaveCount(0);

  await page.getByRole("button", { name: "Always ask me" }).first().click();
  const draft = page.locator("textarea.rule-input");
  await draft.fill("Use a separate test database");
  await draft.press("Shift+Home");
  await d.must("POST", `/api/rounds/${id}/report`, { text: "Test database configured" });
  await expect(status).toHaveAttribute("data-stage", "reported");
  await expect(status).toContainText("Test database configured");
  await expect(draft).toHaveValue("Use a separate test database");
  await expect(draft).toBeFocused();
  expect(await draft.evaluate((el) => [el.selectionStart, el.selectionEnd])).toEqual([0, 28]);

  const inbox = page.locator(".done-view .inbox-btn");
  await expect(inbox).toBeVisible();
  await inbox.click();
  const rail = page.locator("#rail");
  const firstRow = rail.getByRole("button", { name: /Next in line/ });
  await firstRow.focus();
  await d.answer(next, "db", { selected: ["pg"] });
  await expect(firstRow).toContainText("1 of 3 answered");
  await expect(firstRow).toBeFocused();
  const priority = await d.open(named("Priority round", { blockedStep: "Waiting for approval" }));
  await expect(rail.getByRole("button", { name: /Priority round/ })).toBeVisible();
  await expect(firstRow).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(inbox).toBeFocused();
  const nextButton = page.locator(".next-row .btn");
  await expect(nextButton).toContainText("Priority round");
  await expect(raw).toHaveAttribute("open", "");
  await expect(draft).toHaveValue("Use a separate test database");
  await expect(page.locator(".next-count")).toHaveCount(0);
  await page.clock.runFor(7_000);
  await expect(page).toHaveURL(d.url(id));
  await page.screenshot({ path: testInfo.outputPath("reading-result.png"), fullPage: true, animations: "disabled" });
  await nextButton.click();
  await expect(page).toHaveURL(d.url(priority));
});

test("an older result still receives its receipt and later reports", async ({ page }) => {
  const settle = async (title) => {
    const id = await d.open(named(title));
    await d.must("POST", `/api/rounds/${id}/submit`, { answers: { db: { selected: ["pg"] } } });
    return id;
  };
  const id = await settle("Older result");
  for (let i = 1; i <= 30; i++) await settle(`Newer result ${i}`);
  const state = await d.must("GET", "/api/state");
  expect(state.history.some(entry => entry.id === id)).toBe(false);

  await page.goto(d.url(id));
  const status = page.locator(".done-card .receipt");
  await expect(status).toHaveAttribute("data-stage", "saved");
  const final = await d.next(id);
  expect(final.kind).toBe("final");
  expect((await d.ack(id, final.seq)).ok).toBe(true);
  await expect(status).toHaveAttribute("data-stage", "received");
  await d.must("POST", `/api/rounds/${id}/report`, { text: "Initial result" });
  await expect(status).toHaveAttribute("data-stage", "reported");
  await expect(status).toContainText("Initial result");
  await d.must("POST", `/api/rounds/${id}/report`, { text: "Updated result" });
  await expect(status).toContainText("Updated result");
});

for (const mode of ["swipe", "questions"]) {
  test("the rounds drawer owns the keyboard over " + mode + " and restores its opener", async ({ page }) => {
    await page.setViewportSize(mode === "swipe" ? { width:1280, height:800 } : { width:375, height:812 });
    const deck = { title: "Access", goal: "Choose who can read", cards: [
      { id: "who", title: "Open to anyone with a link?", left: "Private", right: "Anyone" },
    ] };
    const id = await d.open(mode === "swipe" ? deck : named("Base"), { mode });
    await d.open(named("Another round"));
    await page.goto(d.url(id));
    const trigger = page.locator(".inbox-btn").first();
    await expect(trigger).toBeVisible();
    await trigger.focus();
    await page.keyboard.press("Enter");
    await expect(page.locator("body")).toHaveClass(/rail-open/);
    const rail = page.locator("#rail");
    await page.keyboard.press("Tab");
    await page.keyboard.press(mode === "swipe" ? "ArrowRight" : "1");
    await expect.soft(page.locator("#rail :focus")).toHaveCount(1, { timeout: 500 });
    await page.keyboard.press("Control+Enter");
    await page.keyboard.press("Escape");
    await expect.soft(page.locator("#overlay")).toBeHidden({ timeout: 700 });
    const state = await d.round(id);
    expect(mode === "swipe" ? state.swipe.answers : state.answers).toEqual({});
    await expect(trigger).toBeFocused();
    await trigger.click();
    await rail.locator(".ib-close").focus();
    await page.keyboard.press("Shift+Tab");
    await expect(page.locator("#rail :focus")).toHaveCount(1);
    await d.open(named("Arrived while reading"));
    await expect(rail.locator(".ib-item")).toHaveCount(3);
    await expect(page.locator("#rail :focus")).toHaveCount(1);
    await page.keyboard.press("Escape");
    await expect(trigger).toBeFocused();
    if (mode === "swipe") {
      await page.keyboard.press("ArrowRight");
      await expect.poll(async () => (await d.round(id)).swipe.answers.who?.side).toBe("right");
    }
  });
}
