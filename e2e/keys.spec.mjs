import { test, expect } from "@playwright/test";
import { SEEN_DELAY_MS } from "../ui/js/seen.js";
import { startDecide, spec } from "./helpers.mjs";
import { card, openRound, opt, until } from "./ui.mjs";

let d;
test.beforeAll(async () => {
  d = await startDecide({ name: "keys" });
});
test.afterAll(async () => d?.stop());

const twoSingles = () =>
  spec({
    questions: [
      { id: "one", type: "single", title: "First?", why: "A.", options: [{ id: "a", label: "A", then: "x" }, { id: "b", label: "B", then: "y" }] },
      { id: "two", type: "single", title: "Second?", why: "B.", options: [{ id: "c", label: "C", then: "x" }, { id: "d", label: "D", then: "y" }] },
      { id: "three", type: "scale", title: "How sure?", why: "C.", min: 1, max: 5 },
    ],
  });

test("1, J, 2 answers the second question", async ({ page }) => {
  const id = await d.open(twoSingles());
  await openRound(page, d, id);
  await page.keyboard.press("1");
  await expect(opt(page, "one", "a")).toHaveAttribute("aria-checked", "true");
  await page.keyboard.press("j");
  await page.keyboard.press("2");
  await expect(opt(page, "two", "d")).toHaveAttribute("aria-checked", "true");
  const a = await until(async () => {
    const x = await d.answers(id);
    return x.one && x.two ? x : null;
  });
  expect(JSON.stringify(a.two)).toContain("d");
});

test("one count in the header, the footer and the segments follows the answers", async ({ page }) => {
  const id = await d.open(twoSingles());
  await openRound(page, d, id);
  await expect(page.locator(".meta-row .count")).toHaveText("0 of 3 decided");
  await expect(page.locator("#bar .bar-count")).toHaveText("0 of 3 decided");
  await page.keyboard.press("1");
  await page.keyboard.press("j");
  await expect(page.locator(".meta-row .count")).toHaveText("1 of 3 decided");
  await expect(page.locator("#bar .bar-count")).toHaveText("1 of 3 decided");
  await expect(page.locator('#bar .seg-dot[data-qid="one"]')).toHaveAttribute("data-state", "answered");
  await expect(page.locator('#bar .seg-dot[data-qid="two"]')).toHaveAttribute("data-state", "current");
});

test("a scale answer counts as answered", async ({ page }) => {
  const id = await d.open(twoSingles());
  await openRound(page, d, id);
  await card(page, "three").scrollIntoViewIfNeeded();
  await card(page, "three").locator(".seg").first().click();
  await page.keyboard.press("k");
  await expect(page.locator('#bar .seg-dot[data-qid="three"]')).toHaveAttribute("data-state", "answered");
});

test("R takes the recommendation, S skips, N jumps to the next open question", async ({ page }) => {
  const s = twoSingles();
  s.questions[0].options[1].recommended = true;
  const id = await d.open(s);
  await openRound(page, d, id);
  await page.keyboard.press("r");
  await expect(opt(page, "one", "b")).toHaveAttribute("aria-checked", "true");
  await page.keyboard.press("n");
  await page.keyboard.press("s");
  await page.keyboard.press("j");
  await expect(page.locator('#bar .seg-dot[data-qid="two"]')).toHaveAttribute("data-state", "skipped");
});

test("the footer shows key hints with a keyboard and touch hints on touch", async ({ page, browser }) => {
  const id = await d.open(twoSingles());
  await openRound(page, d, id);
  await expect(page.locator("#bar .hint-keys")).toBeVisible();
  await expect(page.locator("#bar .hint-touch")).toBeHidden();
  const ctx = await browser.newContext({ hasTouch: true, isMobile: true, viewport: { width: 375, height: 812 } });
  const m = await ctx.newPage();
  await openRound(m, d, id);
  await expect(m.locator("#bar .hint-touch")).toBeVisible();
  await expect(m.locator("#bar .hint-keys")).toBeHidden();
  await ctx.close();
});

test("Ctrl+Enter opens the review dialog and Escape closes it", async ({ page }) => {
  const id = await d.open(twoSingles());
  await openRound(page, d, id);
  await page.keyboard.press("Control+Enter");
  await expect(page.locator("#overlay")).toBeVisible();
  await expect(page.locator("#overlay")).toContainText("Check before sending");
  await page.keyboard.press("Escape");
  await expect(page.locator("#overlay")).toBeHidden();
});

test("leaving the round closes the review dialog: it does not stay over the next screen", async ({ page }) => {
  const id = await d.open(twoSingles());
  await openRound(page, d, id);
  await page.keyboard.press("Control+Enter");
  await expect(page.locator("#overlay")).toBeVisible();
  await page.evaluate(() => (location.hash = "#journal"));
  await expect(page.locator(".jp-list")).toBeVisible();
  await expect(page.locator("#overlay")).toBeHidden();
});

const delayedSubmitTest = test.extend({ serviceWorkers: "block" });

delayedSubmitTest("a pending seen batch stays local while the submit response is delayed", async ({ page }) => {
  const id = await d.open(twoSingles());
  const refused = [];
  page.on("response", (r) => r.status() >= 400 && refused.push(`${r.status()} ${new URL(r.url()).pathname}`));
  const start = Date.UTC(2026, 0, 1);
  await page.clock.install({ time: start });
  await page.clock.pauseAt(start + 10_000);
  await page.addInitScript(() => {
    const fetch = window.fetch;
    window.seenResponses = [];
    window.fetch = (...args) => {
      const response = fetch(...args);
      if (String(args[0]).endsWith("/seen")) window.seenResponses.push(response.then(r => r.status));
      return response;
    };
  });
  // Keep the page waiting for the submit response while the daemon already has the result.
  await page.route("**/api/events?**", route => route.abort());
  let release, committed;
  const hold = new Promise(resolve => { release = resolve; });
  const submitted = new Promise(resolve => { committed = resolve; });
  await page.route(`**/api/rounds/${id}/submit`, async route => {
    const response = await route.fetch();
    committed(response.status());
    await hold;
    await route.fulfill({ response });
  });
  await openRound(page, d, id);
  await card(page, "one").evaluate(el => new Promise(resolve => {
    const observer = new IntersectionObserver(([entry]) => {
      if (entry.intersectionRatio < 0.5) return;
      observer.disconnect();
      resolve();
    }, { threshold: 0.5 });
    observer.observe(el);
  }));
  await page.keyboard.press("Control+Enter");
  await page.locator("#overlay .btn.primary", { hasText: "Send to the agent" }).press("Enter");
  try {
    expect(await submitted).toBe(200);
    await page.clock.runFor(SEEN_DELAY_MS);
    expect(await page.evaluate(() => Promise.all(window.seenResponses))).toEqual([]);
  } finally {
    release();
  }
  await expect(page.locator(".done-card")).toBeVisible();
  expect(refused).toEqual([]);
});
