import { test, expect } from "@playwright/test";
import { startDecide, spec } from "./helpers.mjs";
import { card, openRound, opt, serverAnswer } from "./ui.mjs";

let d;
test.beforeAll(async () => {
  d = await startDecide({ name: "answer-motion" });
});
test.afterAll(async () => d?.stop());

const options = [
  { id: "a", label: "A", then: "A ships." },
  { id: "b", label: "B", then: "B ships." },
  { id: "c", label: "C", then: "C ships." },
];
const round = () => spec({ questions: [
  { id: "pick", type: "single", title: "Which first?", why: "Sets priority.", options, default: ["a"] },
  { id: "score", type: "scale", title: "How confident?", why: "Sets the review depth.", min: 1, max: 5 },
  { id: "sort", type: "rank", title: "Which order?", why: "Sets the queue.", options },
] });

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    const animate = Element.prototype.animate;
    window.answerMotion = [];
    Element.prototype.animate = function (frames, options) {
      const kind = ["mark", "seg-n", "rank-item"].find((cls) => this.classList.contains(cls));
      if (kind) window.answerMotion.push({ kind, oid: this.dataset.oid, frames });
      return animate.call(this, frames, options);
    };
  });
});

const motion = (page) => page.evaluate(() => window.answerMotion);
const rankRows = (page) => card(page, "sort").locator(".rank-item");

test("selection marks and scale values respond once, and rank rows travel to their new positions", async ({ page }) => {
  const id = await d.open(round());
  await openRound(page, d, id);
  await expect(opt(page, "pick", "a")).toHaveAttribute("aria-checked", "true");
  expect(await motion(page)).toEqual([]);

  await opt(page, "pick", "b").click();
  await expect(opt(page, "pick", "b")).toHaveAttribute("aria-checked", "true");
  expect((await motion(page)).map(({ kind }) => kind)).toEqual(["mark", "mark"]);

  await card(page, "score").locator('.seg[data-v="3"]').click();
  await rankRows(page).first().press("Alt+ArrowDown");
  await expect(rankRows(page).first()).toHaveAttribute("data-oid", "b");
  await expect(rankRows(page).nth(1)).toBeFocused();
  const effects = await motion(page);
  expect(effects.map(({ kind }) => kind)).toEqual(["mark", "mark", "seg-n", "rank-item", "rank-item"]);
  const travel = (oid) => parseFloat(effects.find((effect) => effect.oid === oid).frames[0].translate.split(" ")[1]);
  expect(travel("a")).toBeLessThan(0);
  expect(travel("b")).toBeGreaterThan(0);
  expect((await serverAnswer(d, id, "sort")).order).toEqual(["b", "a", "c"]);

  await page.reload();
  await expect(rankRows(page).first()).toHaveAttribute("data-oid", "b");
  expect(await motion(page)).toEqual([]);
});

test("reduced motion keeps the same answers and order without running effects", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  const id = await d.open(round());
  await openRound(page, d, id);
  await opt(page, "pick", "b").click();
  await expect(opt(page, "pick", "b")).toHaveAttribute("aria-checked", "true");
  const step = card(page, "score").locator('.seg[data-v="3"]');
  await step.click();
  await expect(step).toHaveAttribute("aria-checked", "true");
  await rankRows(page).first().getByRole("button", { name: "Down" }).click();
  await expect(rankRows(page).first()).toHaveAttribute("data-oid", "b");
  expect(await motion(page)).toEqual([]);
});
