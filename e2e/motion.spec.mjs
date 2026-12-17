import { test, expect } from "@playwright/test";
import { startDecide, spec } from "./helpers.mjs";
import { openRound } from "./ui.mjs";

let d;
test.beforeAll(async () => { d = await startDecide({ name: "motion" }); });
test.afterAll(async () => d?.stop());
test.beforeEach(async ({ page }) => openRound(page, d, await d.open(spec())));

test("Escape releases a closing sheet immediately and a quick reopen survives the old exit", async ({ page }) => {
  const state = await page.evaluate(() => {
    const button = document.querySelector(".keys-btn");
    const layer = document.querySelector("#overlay");
    button.focus();
    button.click();
    const sheet = layer.firstElementChild;
    const entering = layer.getAnimations().length > 0;
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    const released = layer.inert && document.activeElement === button;
    button.click();
    return { entering, released, replaced: sheet !== layer.firstElementChild && !layer.inert };
  });
  expect(state).toEqual({ entering: true, released: true, replaced: true });
  const layer = page.locator("#overlay");
  await layer.evaluate(el => Promise.all(el.getAnimations({ subtree: true }).map(animation => animation.finished)));
  await expect(layer.getByRole("dialog")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(layer).toBeHidden();
  await expect(page.locator(".keys-btn")).toBeFocused();
});

test("disclosures reverse immediately and switching to reduced motion cancels active transitions", async ({ page }) => {
  const more = page.locator("#q-db .action-more");
  const heights = await more.evaluate(button => {
    const footer = button.closest(".actions");
    const height = () => footer.getBoundingClientRect().height;
    const before = height();
    button.click();
    const opening = footer.getAnimations().find(a => a.effect.getKeyframes().some(frame => frame.height));
    opening.pause();
    opening.currentTime = 100;
    const midway = height();
    button.click();
    const reversed = height();
    button.click();
    return { before, midway, reversed };
  });
  expect(heights.midway).toBeGreaterThan(heights.before);
  expect(heights.reversed).toBeCloseTo(heights.midway, 0);
  // The browser delivers the media query change asynchronously, at the next render.
  await page.evaluate(() => {
    window.preferenceChanged = new Promise(resolve => {
      matchMedia("(prefers-reduced-motion: reduce)").addEventListener("change", () => resolve(), { once: true });
    });
  });
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.evaluate(() => window.preferenceChanged);
  await expect(more).toHaveAttribute("aria-expanded", "true");
  await expect(page.locator("#qa-db")).toBeVisible();
  expect(await page.evaluate(() => {
    document.querySelector(".keys-btn").click();
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    document.querySelector("#q-db .action-more").click();
    return [document.querySelector("#overlay").hidden, document.querySelector("#qa-db").hidden,
      document.getAnimations().filter(a => a.playState === "running").map(a => [a.effect.target.className, a.animationName, a.transitionProperty])];
  })).toEqual([true, true, []]);
});
