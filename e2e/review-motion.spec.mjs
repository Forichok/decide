import { execFileSync } from "node:child_process";
import { expect, test } from "@playwright/test";
import { startDecide, writeFile } from "./helpers.mjs";

let daemon;
test.beforeAll(async ({ browser }) => {
  daemon = await startDecide({ name: "review-motion" });
  const git = (...args) => execFileSync("git", [
    "-c", "user.name=Test", "-c", "user.email=test@example.invalid", "-c", "commit.gpgsign=false", ...args,
  ], { cwd: daemon.project });
  git("init", "-q", "-b", "main");
  writeFile(daemon.project, "number.js", "export const total = 3;\n");
  git("add", ".");
  git("commit", "-qm", "base");
  git("switch", "-qc", "feature");
  writeFile(daemon.project, "number.js", "export const total = 4;\n");
  git("commit", "-qam", "feature");
  const capture = await browser.newPage({ viewport: { width: 360, height: 630 } });
  await capture.setContent("<h1>Order total</h1><p>Four items</p>");
  await capture.screenshot({ path: daemon.project + "/capture.png" });
  await capture.close();
});
test.afterAll(async () => daemon?.stop());

const review = {
  title: "Check the total",
  reviewers: { none: "Fixture" },
  previous: false,
  chapters: [{
    id: "total", title: "Number of items", hunks: ["number.js"],
    focus: [{ at: "number.js:1", kind: "decision", question: "Keep four?", options: ["Keep four", "Restore three"] }],
  }],
};
const task = {
  id: "total", title: "New total", beforeText: "Three items", afterText: "Four items",
  steps: ["Look at the total."], expected: "Four items appear.",
  evidence: [{
    id: "phone", label: "Order total", viewport: "360 × 630", theme: "light", fixture: "order", state: "open",
    before: { image: "capture.png" }, after: { image: "capture.png" },
  }],
};
const visual = {
  title: "Review the order",
  summary: ["The order has a new total."],
  tasks: [task, { ...task, id: "receipt", title: "Check the receipt", manualOnly: true, evidence: [] }],
};

async function open(page, mode, spec) {
  await page.addInitScript(() => {
    const targets = [];
    window.reviewMotion = selector => targets.filter(el => el.matches(selector)).length;
    const animate = Element.prototype.animate;
    Element.prototype.animate = function (...args) {
      targets.push(this);
      return animate.apply(this, args);
    };
  });
  const specFile = writeFile(daemon.project, "round.json", JSON.stringify(spec));
  const { id } = await daemon.must("POST", "/api/rounds", {
    mode, spec, specFile, project: daemon.project, base: "main", head: "feature", open: false,
  });
  await page.goto(daemon.origin + "/?lang=en#r=" + id);
}
const motion = (page, selector) => page.evaluate(selector => window.reviewMotion(selector), selector);

for (const reducedMotion of ["no-preference", "reduce"]) {
  const effects = reducedMotion === "reduce" ? 0 : 1;
  test.describe(reducedMotion, () => {
    test.beforeEach(async ({ page }) => {
      await page.emulateMedia({ reducedMotion });
    });

    test("code review keeps its focus and animates a saved comment once", async ({ page }) => {
      await open(page, "review", review);
      await page.locator(".cr-rail-item").filter({ hasText: "Number of items" }).click();
      const chapter = page.locator("#cr-ch-total");
      await expect(chapter).toBeFocused();
      expect(await motion(page, ".cr-ch-head")).toBe(effects);

      const decision = chapter.getByRole("button", { name: "Keep four", exact: true });
      await decision.click();
      await expect(decision).toHaveAttribute("aria-pressed", "true");

      await chapter.locator("tr.cr-line.add td.t").click();
      const composer = page.locator(".cr-compose");
      await expect(composer.locator("textarea")).toBeFocused();
      expect(await motion(page, ".cr-compose")).toBe(effects);
      await composer.locator("textarea").fill("Check the count again.");
      await composer.locator(".btn.primary").click();
      await expect(chapter.locator(".cr-cm-text")).toHaveText("Check the count again.");
      await decision.click();
      await expect(decision).toHaveAttribute("aria-pressed", "false");
      expect(await motion(page, ".cr-cm")).toBe(effects);
      expect(await motion(page, ".cr-line, .cr-line *")).toBe(0);
    });

    test("visual review moves the controls and markers while keeping captures steady", async ({ page }) => {
      await open(page, "visual", visual);
      const shots = page.locator(".va-side:visible img");
      await page.getByRole("button", { name: "Wipe", exact: true }).click();
      await expect(page.getByRole("slider", { name: "Before and after divider" })).toBeVisible();
      expect(await motion(page, ".va-divider")).toBe(effects);
      expect(await motion(page, ".selection-slide")).toBe(effects);
      await page.getByRole("button", { name: "After", exact: true }).click();
      await expect(shots).toHaveCount(1);
      await shots.evaluate(img => img.decode());
      await shots.click();
      await page.getByRole("textbox", { name: "Remark", exact: true }).fill("Count is now four.");
      await page.getByRole("button", { name: "Save remark", exact: true }).click();
      const remark = page.getByRole("button", { name: /Count is now four/ });
      await expect(remark).toBeVisible();
      expect(await motion(page, ".va-marks-layer .va-pin")).toBe(effects);
      await remark.click();
      expect(await motion(page, ".va-marks-layer .va-pin")).toBe(effects * 2);

      await page.getByRole("button", { name: "Next task", exact: true }).click();
      await expect(page.getByRole("heading", { name: "Check the receipt" })).toBeFocused();
      expect(await motion(page, ".va-task h2")).toBe(effects);
      expect(await motion(page, ".va-scroll, .va-canvas, .va-plane, .va-plane img, .va-plane video")).toBe(0);
    });
  });
}
