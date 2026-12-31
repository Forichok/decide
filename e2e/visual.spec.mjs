// A real round holds screenshots and recordings from a disposable preferences form.
import { execFileSync } from "node:child_process";
import { basename, join } from "node:path";
import { test, expect } from "@playwright/test";
import { startDecide, writeFile } from "./helpers.mjs";

let daemon, spec;
test.beforeAll(async ({ browser }) => {
  daemon = await startDecide({ name: "visual" });
  const git = (...args) => execFileSync("git", ["-c", "user.name=Test", "-c", "user.email=test@example.invalid", "-c", "commit.gpgsign=false", ...args], { cwd: daemon.project, encoding: "utf8" }).trim();
  git("init", "-q", "-b", "main");
  const captures = {};
  for (const [side, label] of [["before", "Save"], ["after", "Save preferences"]]) {
    if (side === "after") git("switch", "-qc", "feature");
    const form = '<meta name="viewport" content="width=device-width"><h1>Preferences</h1><label><input type="checkbox"> Weekly updates</label><button>' + label + '</button><output></output><script>document.querySelector("button").onclick=()=>document.querySelector("output").textContent="Saved"</script>';
    writeFile(daemon.project, "settings.html", form);
    git("add", "settings.html");
    git("commit", "-qm", side);
    const context = await browser.newContext({ viewport: { width: 600, height: 560 }, recordVideo: { dir: daemon.project } });
    const scene = await context.newPage();
    await scene.setContent(form);
    await scene.getByRole("checkbox").check();
    await scene.getByRole("button").click();
    await expect(scene.locator("output")).toHaveText("Saved");
    await scene.screenshot({ path: join(daemon.project, side + ".png") });
    await scene.waitForTimeout(650); // capture the saved state on the recording
    const recording = scene.video();
    await context.close();
    captures[side] = { image: side + ".png", video: basename(await recording.path()), cue: side === "after" ? 0.2 : 0.1 };
  }
  spec = {
    title: "Preferences", lang: "en", summary: ["The save button names what it saves."],
    tasks: [{ id: "save", title: "Save email preferences", beforeText: "The button said Save.", afterText: "The button says Save preferences.",
      steps: ["Select weekly updates.", "Save preferences."], expected: "Saved appears beside the button.",
      evidence: [{ id: "desktop", label: "Email settings", viewport: "600 × 560", theme: "light", fixture: "subscriber", state: "saved", ...captures }] },
    { id: "history", title: "Open the history", beforeText: "History was unavailable.", afterText: "History opens.",
      steps: ["Open history."], expected: "A visit appears.", gap: "The historical environment is offline.", evidence: [] }]
  };
});
test.afterAll(async () => daemon?.stop());

async function open(page, input = spec) {
  const { id } = await daemon.must("POST", "/api/rounds", { mode: "visual", project: daemon.project, base: "main", head: "feature", open: false, specFile: writeFile(daemon.project, "round.json", JSON.stringify(input)), spec: input });
  await page.goto(daemon.origin + "/?lang=en#r=" + id);
  return id;
}

const nextTask = page => page.getByRole("button", { name: "Next task", exact: true }).click();
const previousTask = page => page.getByRole("button", { name: "Previous task", exact: true }).click();
const verdict = page => page.getByRole("button", { name: "To the verdict", exact: true }).click();
const resume = page => page.getByRole("button", { name: "Back to review" }).click();

test("side by side shows both entire phone captures at the initial zoom", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.setContent("<main>Guest sign-in</main><footer style='position:fixed;bottom:0'>Enter</footer>");
  await page.screenshot({ path: join(daemon.project, "phone.png") });
  const input = structuredClone(spec);
  const capture = input.tasks[0].evidence[0];
  capture.viewport = "390 × 844";
  capture.before = capture.after = { image: "phone.png" };
  await page.setViewportSize({ width: 1280, height: 720 });
  await open(page, input);
  const images = page.locator(".va-side img");
  await expect(images).toHaveCount(2);
  for (const image of await images.all()) {
    await image.scrollIntoViewIfNeeded();
    await image.evaluate(img => img.decode());
    const geometry = await image.evaluate(img => {
      const pane = img.closest(".va-scroll");
      const layer = pane.querySelector(".va-marks-layer").getBoundingClientRect();
      const rect = img.getBoundingClientRect();
      return { height: rect.height, width: rect.width, ratio: rect.width / rect.height,
        paneHeight: pane.clientHeight, paneWidth: pane.clientWidth,
        layerAligned: ["left", "top", "right", "bottom"].every(edge => Math.abs(layer[edge] - rect[edge]) < 1) };
    });
    expect(geometry.height).toBeLessThanOrEqual(geometry.paneHeight + 1);
    expect(geometry.width).toBeLessThanOrEqual(geometry.paneWidth + 1);
    expect(geometry.ratio).toBeCloseTo(390 / 844, 2);
    expect(geometry.layerAligned).toBe(true);
  }
  const fitted = await images.first().boundingBox();
  await page.getByRole("combobox", { name: "Zoom" }).click();
  await page.getByRole("option", { name: "150%", exact: true }).click();
  const enlarged = await images.first().boundingBox();
  expect(enlarged.width / fitted.width).toBeCloseTo(1.5, 2);
});

test("Fit keeps the whole phone screenshot in view when flipping, wiping or returning from zoom", async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 630 });
  await page.setContent("<h1>Today</h1><footer style='position:fixed;bottom:0'>End of list</footer>");
  await page.screenshot({ path: join(daemon.project, "today.png"), scale: "css" });
  const input = structuredClone(spec);
  const capture = input.tasks[0].evidence[0];
  capture.viewport = "360 × 630";
  capture.before = capture.after = { image: "today.png" };
  await page.setViewportSize({ width: 1154, height: 926 });
  await open(page, input);

  const button = name => page.getByRole("button", { name, exact: true });
  const zoom = page.getByRole("combobox", { name: "Zoom" });
  const images = page.locator(".va-side:visible img");
  async function checkFit(count) {
    await expect(zoom).toHaveText("Fit");
    await expect(images).toHaveCount(count);
    for (const image of await images.all()) {
      await image.evaluate(img => img.decode());
      const size = await image.evaluate(img => {
        const pane = img.closest(".va-scroll");
        const box = img.getBoundingClientRect();
        const marks = pane.querySelector(".va-marks-layer").getBoundingClientRect();
        return {
          width: box.width, height: box.height, limit: pane.clientHeight, available: pane.clientWidth,
          clipped: pane.scrollHeight > pane.clientHeight + 1 || pane.scrollWidth > pane.clientWidth + 1,
          aligned: ["left", "top", "right", "bottom"].every(k => Math.abs(marks[k] - box[k]) < 1),
        };
      });
      expect(size.height).toBeLessThanOrEqual(size.limit + 1);
      expect(size.width).toBeCloseTo(Math.min(size.limit * 360 / 630, size.available, 360), 0);
      expect(size.height / size.width).toBeCloseTo(630 / 360, 2);
      expect(size.clipped).toBe(false);
      expect(size.aligned).toBe(true);
    }
  }
  await checkFit(2);
  await button("After").click();
  await checkFit(1);
  const corner = await images.first().boundingBox();
  await page.mouse.click(corner.x + corner.width - 8, corner.y + corner.height - 7);
  await page.getByRole("textbox", { name: "Remark" }).fill("Check the bottom corner.");
  await button("Save remark").click();
  await expect(page.getByText("Check the bottom corner.", { exact: true })).toBeVisible();
  await checkFit(1);
  await page.keyboard.press("b");
  await checkFit(1);
  await button("Wipe").click();
  await checkFit(2);
  const divider = page.getByRole("slider", { name: "Before and after divider" });
  const shot = await images.first().boundingBox();
  expect(Math.abs((await divider.boundingBox()).width - shot.width)).toBeLessThan(3);
  await zoom.click();
  await page.getByRole("option", { name: "200%", exact: true }).click();
  expect((await images.first().boundingBox()).width / shot.width).toBeCloseTo(2, 2);
  await images.first().evaluate(img => { img.closest(".va-scroll").scrollTop = 300; });
  await zoom.click();
  await page.getByRole("option", { name: "Fit", exact: true }).click();
  await checkFit(2);
  await page.setViewportSize({ width: 375, height: 812 });
  await checkFit(2);
  await button("Before").click();
  await checkFit(1);
  await page.setViewportSize({ width: 1440, height: 1100 });
  await checkFit(1);
  await button("Side by side").click();
  await checkFit(2);
});

test("Wipe keeps the same width for the same page captured at different heights", async ({ page }) => {
  const input = structuredClone(spec);
  const capture = input.tasks[0].evidence[0];
  capture.viewport = "360 × 630";
  for (const [side, height] of [["before", 630], ["after", 840]]) {
    await page.setViewportSize({ width: 360, height });
    await page.setContent("<h1>Today</h1>");
    await page.screenshot({ path: join(daemon.project, side + "-page.png"), scale: "css" });
    capture[side] = { image: side + "-page.png" };
  }
  await page.setViewportSize({ width: 1154, height: 926 });
  await open(page, input);
  await page.getByRole("button", { name: "Wipe", exact: true }).click();
  const images = page.locator(".va-compare.wipe img");
  await expect(images).toHaveCount(2);
  for (const image of await images.all()) await image.evaluate(img => img.decode());
  const widths = () => images.evaluateAll(nodes => nodes.map(img => img.getBoundingClientRect().width));
  const [before, after] = await widths();
  expect(before).toBeCloseTo(after, 1);
  await page.getByRole("combobox", { name: "Zoom" }).click();
  await page.getByRole("option", { name: "200%", exact: true }).click();
  for (const width of await widths()) expect(width).toBeCloseTo(after * 2, 1);

  const panes = page.locator(".va-compare.wipe .va-scroll");
  const bottom = await panes.last().evaluate(pane => pane.scrollHeight - pane.clientHeight);
  const frame = await panes.last().boundingBox();
  await page.mouse.move(frame.x + frame.width * .75, frame.y + frame.height * .75);
  await page.mouse.wheel(0, bottom);
  await expect.poll(() => panes.evaluateAll(nodes => nodes.map(pane => pane.scrollTop))).toEqual([bottom, bottom]);
});

test("decide on one task, pin a problem on the selected capture and submit the decisions", async ({ page }) => {
  const input = structuredClone(spec);
  const evidence = input.tasks[0].evidence;
  evidence.push({ ...evidence[0], id: "alternate", label: "Alternate capture" });
  const id = await open(page, input);
  const card = page.locator('[data-task="save"]');
  const answer = name => card.getByRole("button", { name, exact: true });
  await answer("Accept").click();
  await expect(answer("Accept")).toHaveAttribute("aria-pressed", "true");
  await answer("Yes, but…").click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("textbox").fill("Keep keyboard focus on Save.");
  await dialog.getByRole("button", { name: "Save" }).click();
  await page.reload();
  await expect(answer("Yes, but…")).toHaveAttribute("aria-pressed", "true");
  await expect(card).toContainText("Keep keyboard focus on Save.");
  await card.getByRole("combobox", { name: "Capture" }).click();
  await page.getByRole("option", { name: /Alternate capture/ }).click();
  await card.locator(".va-controls").getByRole("button", { name: "Mark on the screenshot", exact: true }).click();
  const plane = card.locator(".va-evidence:visible [data-side=after] .va-plane");
  await plane.click({ position: { x: 50, y: 60 } });
  const remark = "The button is clipped here. https://example.test/" + "abcdefghijklmnopqrstuvwxyz".repeat(10);
  await dialog.getByRole("textbox").fill(remark);
  await dialog.getByRole("button", { name: "Save remark" }).click();
  await nextTask(page);
  const other = page.locator('[data-task="history"]');
  await other.getByRole("button", { name: "Reject", exact: true }).click();
  await expect(other.getByRole("button", { name: "Reject", exact: true })).toHaveAttribute("aria-pressed", "true");
  await verdict(page);
  await page.getByRole("button", { name: "Return for changes" }).click();
  await expect(page.locator(".va-result")).toContainText("Keep keyboard focus on Save.");
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(page.locator(".va-result")).toContainText(remark);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  const { result } = await daemon.round(id);
  expect(result.taskDecisions.save).toEqual({ choice: "conditional", note: "Keep keyboard focus on Save." });
  expect(result.taskDecisions.history.choice).toBe("reject");
  expect(result.marks).toContainEqual(expect.objectContaining({ task: "save", evidence: "alternate", side: "after", x: expect.any(Number), y: expect.any(Number) }));
});

test("settings choose the initial layout for paired screenshots", async ({ page }) => {
  await open(page);
  const divider = page.getByRole("slider", { name: "Before and after divider" });
  await expect(page.getByRole("button", { name: "Side by side", exact: true })).toBeVisible();
  await expect(divider).toBeHidden();
  const settings = page.getByRole("button", { name: "Open settings", exact: true });
  const layout = page.getByRole("combobox", { name: "Default screenshot view" });
  const back = page.getByRole("button", { name: "Back", exact: true });
  await settings.click();
  await expect(layout).toHaveText("Side by side", { timeout: 2000 });
  await layout.click();
  await page.getByRole("option", { name: "Wipe", exact: true }).click();
  await back.click();
  await expect(divider).toBeVisible();
  await page.getByRole("button", { name: "Side by side", exact: true }).click();
  await expect(divider).toBeHidden();
  await page.reload();
  await expect(divider).toBeVisible();
  await settings.click();
  await expect(layout).toHaveText("Wipe");
  await layout.click();
  await page.getByRole("option", { name: "Side by side", exact: true }).click();
  await back.click();
  await expect(page.getByRole("button", { name: "Side by side", exact: true })).toBeVisible();
  await expect(divider).toBeHidden();
});

test("compare evidence, mark a region and a recording, and return the round", async ({ page }) => {
  const id = await open(page);
  await expect(page.getByRole("heading", { name: "Save email preferences" })).toBeVisible();
  await page.getByRole("combobox", { name: "Zoom", exact: true }).click();
  // At 200% this image can fit the whole wipe pane when the round list is hidden.
  await page.getByRole("option", { name: "300%", exact: true }).click();
  const viewport = page.locator('[data-side="after"] .va-scroll').first();
  const center = el => [(el.scrollLeft + el.clientWidth / 2) / el.scrollWidth, (el.scrollTop + el.clientHeight / 2) / el.scrollHeight];
  await viewport.evaluate(el => { el.scrollLeft = el.scrollWidth * .24; el.scrollTop = el.scrollHeight * .17; });
  const focus = await viewport.evaluate(center);
  await page.getByRole("button", { name: "Wipe", exact: true }).click();
  await expect.poll(() => viewport.evaluate(el => el.scrollWidth > el.clientWidth && el.scrollHeight > el.clientHeight)).toBe(true);
  const wiped = await viewport.evaluate(center);
  expect(wiped[0]).toBeCloseTo(focus[0], 2);
  expect(wiped[1]).toBeCloseTo(focus[1], 2);
  const divider = page.getByRole("slider", { name: "Before and after divider" });
  await divider.press("ArrowRight");
  expect(Number(await divider.inputValue())).toBeGreaterThan(50);
  await page.getByRole("button", { name: "Side by side", exact: true }).click();
  await page.getByRole("combobox", { name: "Zoom", exact: true }).click();
  await page.getByRole("option", { name: "Fit", exact: true }).click();
  await page.locator(".va-controls").getByRole("button", { name: "Mark on the screenshot", exact: true }).first().click();
  const frame = page.locator('[data-side="after"] .va-plane').first();
  await frame.scrollIntoViewIfNeeded();
  const rect = await frame.boundingBox();
  await page.mouse.move(rect.x + rect.width * .3, rect.y + rect.height * .4);
  await page.mouse.down();
  await page.mouse.move(rect.x + rect.width * .6, rect.y + rect.height * .65);
  await page.mouse.up();
  await page.getByRole("textbox", { name: "Remark" }).fill("Move this button.");
  await page.getByRole("button", { name: "Save remark" }).click();
  await expect(page.getByText("Move this button.", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Recording", exact: true }).click();
  const videos = page.locator(".va-side video");
  await expect.poll(() => videos.first().evaluate(v => v.currentTime)).toBeCloseTo(0, 2);
  await expect.poll(() => videos.nth(1).evaluate(v => v.currentTime)).toBeCloseTo(.1, 2);
  await page.getByRole("button", { name: "Play both" }).click();
  await page.getByRole("button", { name: "Pause both" }).click();
  const timeline = page.getByRole("slider", { name: "Shared timeline" });
  await timeline.press("Home");
  await timeline.press("ArrowRight");
  const time = await videos.first().evaluate(v => v.currentTime);
  await page.getByLabel("Align by action").uncheck();
  await expect.poll(() => videos.first().evaluate(v => v.currentTime)).toBeCloseTo(time, 2);
  await page.getByRole("button", { name: "Mark after frame" }).click();
  await page.getByRole("textbox", { name: "Remark" }).fill("Confirmation arrives here.");
  await page.getByRole("button", { name: "Save remark" }).click();
  await page.getByText("Try it yourself", { exact: true }).click();
  const confirmation = page.getByRole("button", { name: "I checked this myself" }).first();
  await expect(confirmation.locator(".mark")).toBeVisible();
  await expect(confirmation).toHaveCSS("border-radius", "999px");
  await confirmation.click();
  await page.reload();
  await page.getByText("Try it yourself", { exact: true }).click();
  await expect(page.getByRole("button", { name: "I checked this myself" }).first()).toHaveAttribute("aria-pressed", "true");
  await expect(confirmation).toHaveClass(/\bsel\b/);
  await expect(page.getByText("Move this button.", { exact: true })).toBeVisible();
  await verdict(page);
  await page.getByRole("button", { name: "Return for changes" }).click();
  await expect(page.getByText("Returned for changes", { exact: true })).toBeVisible();
  await page.getByText("Revisit the evidence", { exact: true }).click();
  const receipt = page.locator(".va-completed");
  await expect(receipt.getByText("Move this button.", { exact: true })).toBeVisible();
  await expect(receipt.getByRole("button", { name: "Mark on the screenshot", exact: true })).toHaveCount(0);
  await expect(receipt.locator("img").first()).toBeVisible();
  const result = (await daemon.round(id)).result;
  expect(result.marks).toEqual(expect.arrayContaining([
    expect.objectContaining({ text: "Move this button.", side: "after", w: expect.any(Number), h: expect.any(Number) }),
    expect.objectContaining({ text: "Confirmation arrives here.", side: "after", time: expect.any(Number) })
  ]));
});

test("a phone reopens original marks alongside the author's response, then gives the final verdict", async ({ page }) => {
  const first = await open(page);
  const record = body => daemon.must("POST", "/api/rounds/" + first + "/visual", { op: "mark", task: "save", evidence: "desktop", side: "after", ...body });
  await record({ x: .2, y: .3, text: "Move the button." });
  const { visual } = await record({ time: .22, text: "Delay the confirmation." });
  await daemon.must("POST", "/api/rounds/" + first + "/submit", { verdict: "return", note: "Keep the form open." });
  const input = structuredClone(spec);
  input.tasks[0].evidence.push({ ...input.tasks[0].evidence[0], id: "saved", label: "Saved confirmation" });
  input.tasks.push({ id: "persist", title: "Reopen saved preferences", beforeText: "Reload lost the choice.", afterText: "Reload keeps it.",
    manualOnly: true, evidence: [], steps: ["Save and reload the form."], expected: "The checkbox stays selected." });
  input.previous = first;
  input.replies = visual.marks.map((m, i) => ({ ref: m.id, task: "save", evidence: "desktop",
    ...(i === 0 && { x: .4, y: .35 }), text: i === 0 ? "The button moved beside the field." : "The confirmation now waits for save." }));
  await page.setViewportSize({ width: 390, height: 844 });
  const id = await open(page, input);
  await expect(page.getByText("Keep the form open.", { exact: false })).toBeVisible();
  const rechecks = page.locator(".va-recheck");
  await expect(rechecks).toHaveCount(2);
  await expect(rechecks.first().locator(".va-pin")).toHaveCount(2);
  await expect(rechecks.nth(1).locator("video")).toHaveCount(2);
  for (const clip of await rechecks.nth(1).locator("video").all()) {
    await expect.poll(() => clip.evaluate(v => v.currentTime)).toBeCloseTo(.22, 2);
  }
  const accept = page.getByRole("button", { name: "Accept changes" });
  await verdict(page);
  await expect(accept).toBeDisabled();
  await resume(page);
  await nextTask(page);
  await page.getByRole("combobox", { name: "Capture", exact: true }).click();
  await page.getByRole("option", { name: /Saved confirmation/ }).click();
  await expect(page.getByRole("heading", { name: "Saved confirmation", exact: true })).toBeVisible();
  const topEdges = await page.locator(".va-evidence:visible .va-side .va-scroll").evaluateAll(panes => panes.map(p => p.getBoundingClientRect().top));
  expect(Math.abs(topEdges[0] - topEdges[1])).toBeLessThan(1);
  await expect(page.getByRole("heading", { name: "Email settings", exact: true })).toHaveCount(0);
  await previousTask(page);
  await rechecks.first().getByRole("button", { name: "Still open" }).click();
  await page.reload();
  await expect(page.locator(".va-recheck").first().getByRole("button", { name: "Still open" })).toHaveAttribute("aria-pressed", "true");
  for (const item of await page.locator(".va-recheck").all()) await item.getByRole("button", { name: "Fixed", exact: true }).click();
  await verdict(page);
  await expect(accept).toBeDisabled();
  await resume(page);
  await nextTask(page);
  await nextTask(page);
  await page.getByRole("button", { name: "Request a capture" }).click();
  await expect(page.getByRole("button", { name: "Capture requested" })).toBeDisabled();
  await nextTask(page);
  const manual = page.locator('[data-task="persist"]');
  await expect(manual.getByRole("heading", { name: "Missing evidence" })).toHaveCount(0);
  await manual.getByRole("button", { name: "I checked this myself" }).click();
  await previousTask(page);
  await page.locator('[data-task="history"]').getByRole("button", { name: "I checked this myself" }).click();
  await verdict(page);
  await expect(accept).toBeEnabled();
  await resume(page);
  await page.locator('[data-task="history"]').getByRole("button", { name: "I checked this myself" }).click();
  await verdict(page);
  await expect(accept).toBeDisabled();
  await resume(page);
  await page.getByRole("button", { name: "I accept this gap" }).click();
  await verdict(page);
  await expect(accept).toBeEnabled();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await accept.click();
  await expect(page.getByRole("heading", { name: "Changes accepted" })).toBeVisible();
  const result = (await daemon.round(id)).result;
  expect(result.resolutions).toEqual(Object.fromEntries(visual.marks.map(m => [m.id, "fixed"])));
  expect(result.gaps.history).toBe(true);
  const summary = page.locator(".va-result");
  await expect(summary).toContainText("Move the button. · Fixed");
  await expect(summary).toContainText("Delay the confirmation. · Fixed");
});

test("the bar and the list under the verdict name what is still undecided and lead to it", async ({ page }) => {
  await open(page);
  const bar = page.locator(".va-bar");
  await expect(bar).toContainText("Tasks decided: 0 of 2");
  await bar.getByRole("button", { name: "All tasks" }).click();
  await expect(page.getByRole("dialog")).toContainText("Next: Save email preferences");
  await page.keyboard.press("Escape");
  await expect(bar.getByRole("button", { name: "To the verdict", exact: true })).not.toHaveClass(/\bprimary\b/);
  // one line per task that holds the approval back, each a way to its card
  const left = page.locator(".va-outstanding li");
  await expect(left).toHaveCount(1);
  await expect(left).toContainText("Open the history");
  await expect(left).toContainText("has no captures");
  await bar.getByRole("button", { name: "To the verdict", exact: true }).click();
  await expect(page.locator("#va-note")).toBeFocused();
  await expect(bar).toBeHidden(); // the verdict is on screen: the bar would only repeat it
  await left.getByRole("button").click();
  await expect(page.locator('[data-task="history"]')).toBeInViewport();
  await previousTask(page);
  await page.locator('[data-task="save"]').getByRole("button", { name: "Accept", exact: true }).click();
  await expect(bar).toContainText("Tasks decided: 1 of 2");
});

test("paired screenshots that do not fit side by side open as a wipe until the reader picks a layout", async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 812 });
  await open(page);
  const wipe = page.getByRole("button", { name: "Wipe", exact: true });
  await expect(wipe).toHaveAttribute("aria-pressed", "true");
  await page.getByRole("button", { name: "Side by side", exact: true }).click();
  await page.setViewportSize({ width: 390, height: 812 });
  await expect(page.getByRole("button", { name: "Side by side", exact: true })).toHaveAttribute("aria-pressed", "true");
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});

test("one task at a time, keyboard decisions and manual checks stay independent", async ({ page }) => {
  const id = await open(page);
  await expect(page.locator(".va-task:visible")).toHaveCount(1);
  await expect(page.locator(".va-decisions")).toBeInViewport();
  await expect(page.getByRole("button", { name: "Side by side" })).toHaveAttribute("aria-pressed", "true");
  for (const side of ["before", "after", "before"]) {
    await page.keyboard.press("b");
    await expect(page.locator(".va-side:visible")).toHaveCount(1);
    await expect(page.locator(".va-side:visible")).toHaveAttribute("data-side", side);
  }
  await page.getByRole("button", { name: "Side by side" }).click();
  await page.keyboard.press("1");
  await expect(page.getByRole("button", { name: "Accept", exact: true })).toHaveAttribute("aria-pressed", "true");
  await page.keyboard.press("ArrowRight");
  await expect(page.getByRole("heading", { name: "Open the history" })).toBeVisible();
  await expect(page.locator(".va-task:visible")).toHaveCount(1);
  await page.keyboard.press("1");
  await expect(page.getByRole("button", { name: "Accept", exact: true })).toHaveAttribute("aria-pressed", "true");
  await page.keyboard.press("Control+Enter");
  await expect(page.getByRole("button", { name: "Accept changes" })).toBeDisabled();
  await page.keyboard.type("1234");
  await expect(page.locator("#va-note")).toHaveValue("1234");
  await resume(page);
  await page.keyboard.press("k");
  await expect(page.getByRole("heading", { name: "Save email preferences" })).toBeVisible();
  const { visual } = await daemon.round(id);
  expect(visual.taskDecisions).toEqual({ save: { choice: "accept" }, history: { choice: "accept" } });
  expect(visual.checks).toEqual({});
  expect(visual.gaps).toEqual({});
});

test("mark the visible half of a wipe without shrinking it, then flip between full captures", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const id = await open(page);
  const wipe = page.locator(".va-compare.wipe");
  await expect(wipe).toBeVisible();
  const width = (await wipe.boundingBox()).width;
  await page.getByRole("button", { name: "Mark on the screenshot" }).click();
  await expect(wipe).toBeVisible();
  const before = wipe.locator("[data-side=before] img");
  await before.evaluate(el => el.decode());
  const box = await before.boundingBox();
  expect(box.width).toBeGreaterThan(width * .95);
  await page.mouse.click(box.x + box.width * .25, box.y + box.height * .25);
  await page.getByRole("textbox", { name: "Remark" }).fill("This is the original.");
  await page.keyboard.press("Control+Enter");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(wipe).toBeVisible();
  const { visual } = await daemon.round(id);
  expect(visual.marks).toHaveLength(1);
  expect(visual.marks[0].side).toBe("before");
  expect(visual.marks[0].x).toBeCloseTo(.25, 2);
  expect(visual.marks[0].y).toBeCloseTo(.25, 2);
  await page.keyboard.press("b");
  await expect(page.locator("[data-side=after]")).toBeHidden();
  await page.keyboard.press("b");
  await expect(page.locator("[data-side=before]")).toBeHidden();
  await expect(page.locator("[data-side=after]")).toBeVisible();
});

test("a visual condition draft reopens on the right task and cancel discards it", async ({ page }) => {
  const id = await open(page);
  await nextTask(page);
  await page.locator(".va-bar:visible").getByRole("button", { name: "Later", exact: true }).click();
  const field = page.locator("#va-condition");
  await field.fill("When the archive returns");
  await page.reload();
  await expect(page.getByRole("heading", { name: "Open the history" })).toBeVisible();
  await expect(field).toHaveValue("When the archive returns", { timeout: 1300 });
  expect((await daemon.round(id)).visual.taskDecisions?.history).toBeUndefined();
  await page.getByRole("dialog").getByRole("button", { name: "Cancel" }).click();
  await page.reload();
  await expect(page.getByRole("heading", { name: "Open the history" })).toBeVisible();
  await expect(page.getByRole("dialog")).toHaveCount(0);
});

test("a reload restores the draft on its original capture and keeps the verdict note separate", async ({ page }) => {
  const input = structuredClone(spec);
  const evidence = input.tasks[0].evidence;
  evidence.push({ ...evidence[0], id: "other", label: "Other view" });
  const id = await open(page, input);
  await verdict(page);
  await page.locator("#va-note").fill("Overall note");
  await resume(page);
  await page.getByRole("combobox", { name: "Capture" }).click();
  await page.getByRole("option", { name: /Other view/ }).click();
  await page.getByRole("button", { name: "Mark on the screenshot" }).click();
  await page.keyboard.press("ArrowRight");
  await page.keyboard.press("Enter");
  await page.getByRole("textbox", { name: "Remark" }).fill("Check this label");
  await page.reload();
  await expect(page.getByRole("textbox", { name: "Remark" })).toHaveValue("Check this label");
  await expect(page.getByRole("combobox", { name: "Capture" })).toContainText("Other view");
  expect((await daemon.round(id)).visual.marks).toHaveLength(0);
  await page.getByRole("button", { name: "Save remark" }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  const { visual } = await daemon.round(id);
  expect(visual.marks[0]).toMatchObject({ task: "save", evidence: "other", side: "after", text: "Check this label" });
  expect(visual.marks[0].x).toBeCloseTo(.525, 2);
  await nextTask(page);
  await page.reload();
  await expect(page.getByRole("heading", { name: "Open the history" })).toBeVisible();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await verdict(page);
  await expect(page.locator("#va-note")).toHaveValue("Overall note");
});

// These two tests use page.route to hold a response. WebKit otherwise
// allows the service worker to take the request before the test sees it.
const delayedSaveTest = test.extend({ serviceWorkers: "block" });

async function holdSave(page) {
  let release, started;
  const wait = new Promise(resolve => { release = resolve; });
  const pending = new Promise(resolve => { started = resolve; });
  await page.route("**/visual", async route => {
    const response = await route.fetch();
    started();
    await wait;
    await route.fulfill({ response });
  }, { times: 1 });
  return { release, pending };
}

delayedSaveTest("a visual condition stays read-only while the save is pending", async ({ page }) => {
  await open(page);
  const { release, pending } = await holdSave(page);
  await page.getByRole("button", { name: "Yes, but…", exact: true }).click();
  const field = page.locator("#va-condition");
  await field.fill("Beta");
  await field.press("Control+Enter");
  await pending;
  try {
    await expect(field).not.toBeEditable({ timeout: 1000 });
    await expect(page.locator(".va-compose .primary")).toBeDisabled();
  } finally { release(); }
  await expect(field).toHaveCount(0);
  await expect(page.locator(".va-task:visible")).toContainText("Beta");
});

delayedSaveTest("a late save of a pin cannot erase the next pin draft", async ({ page }) => {
  const id = await open(page);
  const { release, pending } = await holdSave(page);
  const pin = async text => {
    await page.getByRole("button", { name: "Mark on the screenshot" }).click();
    await page.keyboard.press("Enter");
    await page.locator("#va-remark").fill(text);
  };
  await pin("First pin");
  await page.locator("#va-remark").press("Control+Enter");
  await pending;
  const response = page.waitForResponse(r => r.url().endsWith("/visual"));
  try {
    await page.keyboard.press("Escape");
    await pin("Next pin");
  } finally { release(); }
  await response;
  await expect(page.locator(".va-pin:visible").first()).toBeVisible();
  const draft = await page.evaluate(id => sessionStorage.getItem("decide.visual.pin." + id), id);
  expect(JSON.parse(draft)?.text).toBe("Next pin");
  await page.reload();
  await expect(page.locator("#va-remark")).toHaveValue("Next pin");
});

test("the owner orders a synthetic recheck from a mark and confirms the agent's report on the current build",async ({page})=>{
  const input = structuredClone(spec);
  input.tasks.length = 1;
  input.task = "Save target for recheck";
  const choices = await daemon.open({ title: "Save button", task: input.task,
    questions: [{ id: "save", title: "Correct save button", type: "text" }] });
  await daemon.must("POST", "/api/rounds/" + choices + "/submit", { answers: { save: { text: "Visible with a long name" } } });
  const version = execFileSync("git", ["rev-parse", "feature"], { cwd: daemon.project, encoding: "utf8" }).trim();
  input.outcomes = [{ decision: choices + "/save", target: "save", check: "Inspect button", version, status: "met", result: "Button is visible" }];
  input.tasks[0].evidence[0].after.elements=[{role:"button",name:"Save preferences",x:0,y:0,w:.8,h:.75}];
  const id=await open(page,input);
  const card=page.locator('[data-task="save"]');
  const outcome = page.locator(".task-flow .tf-row");
  await card.locator(".va-try summary").click();
  await card.locator(".va-try .va-toggle").click();
  await expect(outcome).toBeHidden();
  await card.locator(".va-controls").getByRole("button",{name:"Mark on the screenshot",exact:true}).click();
  await card.locator(".va-evidence:visible [data-side=after] .va-plane").click({position:{x:50,y:60}});
  const dialog=page.getByRole("dialog");
  await dialog.getByRole("textbox").fill("The button is clipped for a long name.");
  await dialog.getByRole("button",{name:"Save remark"}).click();
  const pin=page.locator(".va-marks li").first();
  await expect(pin).toContainText("button · Save preferences");
  // A real press spans frames. In WebKit a focusable ancestor used to scroll
  // the screenshot under the pointer before the button received mouseup.
  const pageFocus = await page.evaluateHandle(() => {
    const focus = [];
    document.querySelector("main").addEventListener("focus", e => focus.push(e.target.tagName));
    return focus;
  });
  await pin.getByRole("button", { name: "Request recheck" }).click({ delay: 200 });
  expect(await pageFocus.jsonValue()).toEqual([]);
  await expect(dialog.getByRole("combobox")).toBeVisible();
  await expect(dialog.getByRole("textbox")).toHaveCount(0);
  await dialog.getByRole("combobox").selectOption("words");
  await dialog.getByRole("spinbutton").fill("81");
  await dialog.getByRole("button",{name:"Send request"}).click();
  await expect(pin).toContainText("81 words");
  await expect(outcome).toBeVisible();
  const next=await daemon.next(id);
  expect(next.kind).toBe("ask");
  const {ask}=next.payload;
  const build=(await daemon.round(id)).spec.range.head;
  await daemon.ack(id,next.seq);
  await daemon.explain(id,"save","Button is visible after save.",{askId:ask.id,recheck:{build,verdict:"pass",check:"sample-81"}});
  await expect(pin).toContainText("Button is visible after save.");
  await expect(outcome).toBeVisible();
  await page.reload();
  await expect(pin).toContainText(build.slice(0,8));
  await page.setViewportSize({width:375,height:812});
  await pin.getByRole("button",{name:"Confirm result"}).click();
  await expect(pin).toContainText("Confirmed by you");
  await expect(outcome).toBeHidden();
  expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(375);
  await verdict(page);
  await page.locator(".va-verdict").getByRole("button",{name:"Accept changes",exact:true}).click();
  await expect(page.locator(".va-result")).toBeVisible();
  expect((await daemon.round(id)).result.marks[0].recheck.confirmed).toBe(true);
});

test("a Russian recheck names the marked control and matches the length to the unit", async ({ page }) => {
  const input = structuredClone(spec);
  input.tasks[0].evidence[0].after.elements = [
    { role: "button", name: "Сохранить", x: 0, y: 0, w: 0.8, h: 0.75 },
  ];
  const id = await open(page, input);
  await daemon.must("POST", "/api/rounds/" + id + "/visual", {
    op: "mark", task: "save", evidence: "desktop", side: "after", x: 0.2, y: 0.4, text: "Длинное название",
  });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(daemon.origin + "/?lang=ru#r=" + id);
  const mark = page.locator(".va-marks li").first();
  await mark.getByRole("button", { name: "Запросить проверку" }).click();
  const dialog = page.getByRole("dialog");
  const count = dialog.getByRole("spinbutton");
  const unit = dialog.getByRole("combobox");
  await count.fill("81");
  await expect(unit.locator("option:checked")).toHaveText("слово", { timeout: 1500 });
  await count.fill("22");
  await expect(unit.locator("option:checked")).toHaveText("слова");
  await unit.selectOption("characters");
  await expect(unit.locator("option:checked")).toHaveText("символа");
  await count.fill("11");
  await expect(unit.locator("option:checked")).toHaveText("символов");
  await count.fill("21");
  await expect(unit.locator("option:checked")).toHaveText("символ");
  await dialog.getByRole("button", { name: "Отправить запрос" }).click();
  await expect(mark).toContainText("Кнопка · Сохранить");
  await expect(mark).toContainText("21 символ");
  const next = await daemon.next(id);
  expect(next.payload.ask.recheck.element.role).toBe("button");
  expect(next.payload.ask.recheck.sample).toEqual({ unit: "characters", count: 21 });
  await daemon.ack(id, next.seq);
});

test("a visual outcome follows the owner's manual check without a reload", async ({ page }) => {
  const input = structuredClone(spec);
  input.tasks.length = 1;
  input.task = "Preference screens";
  const choices = await daemon.open({ title: "Preference copy", task: input.task,
    questions: [{ id: "wording", title: "Save button", type: "text" }] });
  await daemon.must("POST", "/api/rounds/" + choices + "/submit", { answers: { wording: { text: "Save preferences" } } });
  const version = execFileSync("git", ["rev-parse", "feature"], { cwd: daemon.project, encoding: "utf8" }).trim();
  input.outcomes = [{ decision: choices + "/wording", target: "save", check: "Inspect action", version, status: "met", result: "Updated label" }];
  const id = await open(page, input);
  const item = page.locator(".task-flow .tf-row");
  await expect(item).toBeVisible();
  const steps = page.locator(".va-task .va-try");
  await steps.locator("summary").click();
  const checked = steps.locator(".va-toggle");
  await checked.click();
  await expect(page.locator(".task-flow .tf-more .tf-row")).toHaveCount(1);
  await expect(item).toBeHidden();
  const group = page.locator(".task-flow .tf-more");
  const summary = group.locator("summary");
  await summary.click();
  await expect(item).toBeVisible();
  await item.getByRole("button").focus();
  const focused = await page.evaluateHandle(() => document.activeElement);
  await daemon.must("POST", "/api/rounds/" + id + "/visual", {
    op: "mark", task: "save", evidence: "desktop", side: "after", x: .3, y: .3, text: "Check the crop on a narrow phone.",
  });
  await expect(page.locator(".va-marks")).toContainText("Check the crop on a narrow phone.");
  expect(await focused.evaluate(el => el === document.activeElement)).toBe(true);
  const decisions = page.locator(".va-decisions");
  const reject = decisions.locator('[data-choice="reject"]');
  await reject.click();
  await expect(item.locator(".tf-result")).toHaveClass(/open/);
  await reject.click();
  await expect(group).toHaveAttribute("open", "");
  await expect(item.locator(".tf-result")).toHaveClass(/met/);
  await decisions.locator('[data-choice="conditional"]').click();
  const field = page.locator("#va-condition");
  await field.fill("Check the smaller breakpoints.");
  await field.press("Control+Enter");
  await expect(item.locator(".tf-result")).toHaveClass(/open/);
  await decisions.locator('[data-choice="accept"]').click();
  await expect(item.locator(".tf-result")).toHaveClass(/met/);
  await checked.click();
  await expect(item.locator(".tf-result")).toHaveClass(/open/);
});

test("a replaced decision updates an open visual check and its verdict without dropping remarks", async ({ page, context }, testInfo) => {
  await page.setViewportSize({ width: 375, height: 812 });
  const input = structuredClone(spec);
  input.tasks.length = 1;
  input.task = "Save label after revision";
  const choices = await daemon.open({ title: "Save button", task: input.task,
    questions: [{ id: "label", title: "Button label", type: "text" }] });
  await daemon.must("POST", `/api/rounds/${choices}/submit`, { answers: { label: { text: "Save preferences" } } });
  const version = execFileSync("git", ["rev-parse", "feature"], { cwd: daemon.project, encoding: "utf8" }).trim();
  const decision = `${choices}/label`;
  input.outcomes = [{ decision, target: "save", check: "Inspect button label", version, status: "met", result: "Updated label" }];
  const id = await open(page, input);
  await daemon.must("POST", `/api/rounds/${id}/visual`, {
    op: "mark", task: "save", evidence: "desktop", side: "after", x: .3, y: .3, text: "Keep the button beside the field.",
  });
  await page.locator(".va-task .va-try summary").click();
  await page.locator(".va-task .va-try .va-toggle").click();
  const flow = page.locator(".task-flow");
  await flow.locator(".tf-more summary").click();
  await expect(flow.locator(".tf-result.met")).toContainText("Updated label");
  const capture = await page.locator(".va-task .va-evidence:visible").elementHandle();
  const confirmation = await context.newPage();
  await confirmation.setViewportSize({ width: 375, height: 812 });
  await confirmation.goto(page.url());
  await verdict(confirmation);
  const panel = confirmation.locator(".va-verdict");
  const approve = panel.getByRole("button", { name: "Accept changes", exact: true });
  await expect(approve).toBeEnabled();
  const note = panel.locator("#va-note");
  await note.fill("Use the new label in both layouts.");
  await note.press("Shift+Home");

  const revision = await daemon.must("POST", "/api/journal/revise", { project: daemon.project, decision });
  await daemon.must("POST", `/api/rounds/${revision.id}/submit`, { answers: { label: { text: "Save email settings" } } });
  await expect(flow.getByText(/decision.*changed/i)).toContainText("return");
  await expect(flow.locator(".tf-result.met")).toHaveCount(0);
  expect(await capture.evaluate(el => el.isConnected)).toBe(true);
  await expect(panel.getByText(/decision.*changed/i)).toContainText("return");
  await expect(approve).toBeDisabled();
  await expect(note).toBeFocused();
  await expect(note).toHaveValue("Use the new label in both layouts.");
  expect(await note.evaluate(el => [el.selectionStart, el.selectionEnd])).toEqual([0, 34]);
  expect(await confirmation.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await expect(confirmation.locator("#toast.show")).toHaveCount(0);
  await confirmation.screenshot({ path: testInfo.outputPath("visual-outdated.png"), animations: "disabled" });
  await panel.getByRole("button", { name: "Return for changes", exact: true }).click();
  await expect(confirmation.locator(".va-result")).toContainText("Keep the button beside the field.");
  const { result } = await daemon.round(id);
  expect(result).toMatchObject({ verdict: "return", note: "Use the new label in both layouts.", outdatedDecisions: [decision] });
});
