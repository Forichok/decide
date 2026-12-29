// Locators and waits shared by the specs.

import { expect } from "@playwright/test";

export const card = (page, qid) => page.locator(`#q-${qid}`);
export const opt = (page, qid, oid) => page.locator(`#q-${qid} .opt[data-oid="${oid}"]`);
export const saved = (page) => page.locator("#bar .bar-save");
export const openMoreActions = (question) => question.locator('.action-more[aria-expanded="false"]').click();

export async function clickAfterLayout(button, animatedAncestor) {
  if (animatedAncestor) await animatedAncestor.evaluate(async (element) => {
    await Promise.allSettled(element.getAnimations().map((animation) => animation.finished));
  });
  await button.scrollIntoViewIfNeeded();
  // WebKit can still be scrolling after the button is visible.
  await expect.poll(() => button.evaluate(async (element) => {
    const measure = () => {
      const rect = element.getBoundingClientRect();
      const x = rect.x + rect.width / 2;
      const y = rect.y + rect.height / 2;
      return element.contains(document.elementFromPoint(x, y)) ? { x, y, scroll: scrollY } : null;
    };
    const before = measure();
    if (!before) {
      element.scrollIntoView({ block: "center", behavior: "instant" });
      return false;
    }
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    const after = measure();
    return Boolean(after && after.scroll === before.scroll && Math.abs(after.x - before.x) < 0.5 && Math.abs(after.y - before.y) < 0.5);
  })).toBe(true);
  await button.click();
}

export async function openRound(page, d, id) {
  await page.goto(d.url(id));
  await page.locator(".card").first().waitFor();
}

// Waits until the server holds an answer for the question; null when none arrives in time.
export async function serverAnswer(d, id, qid, ms = 8000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const a = (await d.answers(id))[qid];
    if (a !== undefined && a !== null) return a;
    await new Promise((r) => setTimeout(r, 100));
  }
  return null;
}

// Waits until a condition on the round, read from the server, holds.
export async function until(fn, ms = 8000) {
  const end = Date.now() + ms;
  let last;
  while (Date.now() < end) {
    last = await fn();
    if (last) return last;
    await new Promise((r) => setTimeout(r, 100));
  }
  return last;
}

// On macOS, WebKit uses Option+Tab to include links and buttons in the tab order.
export const tabKey = browserName => browserName === "webkit" && process.platform === "darwin" ? "Alt+Tab" : "Tab";
