import { test, expect } from "@playwright/test";
import { startDecide, MOBILE } from "./helpers.mjs";
import { until } from "./ui.mjs";

let d;
test.beforeAll(async () => {
  d = await startDecide({ name: "swipe" });
});
test.afterAll(async () => d?.stop());

const deck = (over = {}) => ({
  title: "E2E deck",
  goal: "Pick a few things",
  brief: [{ kind: "decision", text: "Phones first" }],
  cards: [
    { id: "c1", title: "Dark mode first?", left: { label: "Light only" }, right: { label: "Ship dark" }, recommended: "right", reason: "most users ask" },
    { id: "c2", title: "Weekly digest?", left: { label: "No digest" }, right: { label: "Weekly" } },
    { id: "c3", title: "Offline support?", left: { label: "Online only" }, right: { label: "Offline too" } },
  ],
  ...over,
});

const front = (page) => page.locator(".sw-card.front");
const open = async (page, over) => {
  const id = await d.open(deck(over), { mode: "swipe" });
  await page.goto(d.url(id));
  await front(page).waitFor();
  return id;
};

test("until the agent estimates confidence, show actual progress on a phone", async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 667 });
  const id = await open(page);
  await expect(page.locator(".sw-conf")).toBeHidden({ timeout: 1200 });
  await expect(page.locator(".sw-history-short")).toContainText("0/3");
  await page.keyboard.press("ArrowRight");
  await expect(page.locator(".sw-history-short")).toContainText("1/3");
  await d.push(id, { confidence: 60 });
  await expect(page.locator(".sw-conf-num")).toHaveText("60%");
  await expect(page.locator(".sw-conf")).toBeVisible();
});

test("the deck shows the front card with two sides and the recommended one marked", async ({ page }) => {
  await open(page);
  await expect(front(page)).toContainText("Dark mode first?");
  await expect(front(page).locator(".sw-side")).toHaveCount(2);
  await expect(front(page).locator(".sw-side.rec")).toContainText("Ship dark");
});

test("without an explicit recommendation neither direction is visually preferred", async ({ page }) => {
  const ordinary = deck().cards[1];
  await open(page, {
    issues: [{ id: "route", key: "P-42", title: "Duplicate saves" }],
    cards: [ordinary, { ...ordinary, id: "focus", issueRefs: "route" }],
  });
  const appearance = controls => controls.evaluateAll(nodes => nodes.map(node => {
    const { color, backgroundImage, backgroundColor, borderColor } = getComputedStyle(node);
    return { color, backgroundImage, backgroundColor, borderColor };
  }));
  const neutral = async controls => {
    await expect(controls).toHaveCount(2);
    const [left, right] = await appearance(controls);
    expect(right).toEqual(left);
  };
  await neutral(front(page).locator(".sw-side"));
  await neutral(page.locator(".sw-key:is(.left,.right)"));
  await page.keyboard.press("ArrowRight");
  await expect(front(page)).toHaveClass(/\bsw-focus\b/);
  await neutral(front(page).locator(".sw-side"));
});

test("arrow keys answer: right, left and up (skip) move through the deck and reach the end screen", async ({ page }) => {
  const id = await open(page);
  await page.keyboard.press("ArrowRight");
  await expect(front(page)).toContainText("Weekly digest?");
  await page.keyboard.press("ArrowLeft");
  await expect(front(page)).toContainText("Offline support?");
  await page.keyboard.press("ArrowUp");
  await expect(page.locator(".sw-end")).toBeVisible();
  const a = await until(async () => {
    const x = (await d.round(id)).swipe?.answers ?? {};
    return x.c1 && x.c2 ? x : null;
  });
  expect(JSON.stringify(a.c1)).toContain("right");
  expect(JSON.stringify(a.c2)).toContain("left");
});

test("backspace takes the last answer back", async ({ page }) => {
  await open(page);
  await page.keyboard.press("ArrowRight");
  await expect(front(page)).toContainText("Weekly digest?");
  await page.keyboard.press("Backspace");
  await expect(front(page)).toContainText("Dark mode first?");
});

test("a drag lifts the stack and releases from the position under the pointer", async ({ page }) => {
  const id = await open(page);
  const title = await front(page).getByRole("heading").boundingBox();
  const x = title.x + title.width / 2;
  const y = title.y + title.height / 2;
  const next = page.locator(".sw-card.back.b1");
  const shellY = () => next.evaluate(el => new DOMMatrixReadOnly(getComputedStyle(el).transform).f);
  const restingY = await shellY();

  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + 62, y, { steps: 4 });
  expect(await shellY()).toBeLessThan(restingY);
  await page.mouse.up();
  await expect(front(page)).toHaveCSS("transform", "none");
  await expect(front(page)).toHaveAttribute("data-card", "c1");

  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + 130, y, { steps: 4 });
  await page.evaluate(() => {
    const card = document.querySelector(".sw-card.front");
    const transform = getComputedStyle(card).transform;
    document.addEventListener("pointerup", () => {
      window.swipeRelease = {
        from: card.getAnimations()[0]?.effect.getKeyframes()[0].transform,
        transform,
        inert: card.inert,
        next: document.querySelector(".sw-card.front").dataset.card,
      };
    }, { once: true });
  });
  await page.mouse.up();
  const release = await page.evaluate(() => window.swipeRelease);
  expect(release).toMatchObject({ from: release.transform, inert: true, next: "c2" });
  await expect.poll(async () => (await d.round(id)).swipe.answers.c1?.side).toBe("right");
});

test("reduced motion advances and undoes without an outgoing card", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  const id = await open(page);
  await page.keyboard.press("ArrowRight");
  await expect(front(page)).toHaveAttribute("data-card", "c2");
  await expect(page.locator(".sw-card.departing")).toHaveCount(0);
  await expect(front(page)).toHaveCSS("transform", "none");
  await page.keyboard.press("Backspace");
  await expect(front(page)).toHaveAttribute("data-card", "c1");
  await expect(front(page)).toHaveCSS("transform", "none");
  await expect.poll(async () => (await d.round(id)).swipe.answers).toEqual({});
});

test("the card's question button sends a default explanation or a custom question", async ({ page }) => {
  await page.addInitScript(() => {
    window.arrivals = [];
    const animate = Element.prototype.animate;
    Element.prototype.animate = function (frames, options) {
      const effect = animate.call(this, frames, options);
      if (options?.id === "sw-reply") {
        window.arrivals.push(this.dataset.reply);
        if (window.arrivals.length === 2) {
          effect.pause();
          effect.currentTime = 80;
        }
      }
      return effect;
    };
  });
  const id = await open(page);
  const explain = front(page).getByRole("button", { name: "Ask about this card" });
  await expect(explain).toHaveAttribute("title", "Ask about this card");
  await explain.focus();
  await page.keyboard.press("Enter");
  await expect(explain).toHaveAttribute("aria-expanded", "true");
  await front(page).getByRole("button", { name: "Explain this card" }).click();
  await expect(front(page).getByText("Waiting for the agent…")).toBeVisible();
  await expect.poll(async () => (await d.round(id)).dialog.map(({ qid, ask }) => ({ qid, ask })))
    .toEqual([{ qid: "c1", ask: "" }]);
  const [{ id: askId }] = (await d.round(id)).dialog;
  await d.explain(id, "c1", "Dark mode is the first theme in this proposal.", { askId });
  const firstReply = front(page).locator(".sw-explain").filter({ hasText: "Dark mode is the first theme in this proposal." });
  await expect(firstReply).toBeVisible();
  expect(await page.evaluate(() => window.arrivals)).toEqual([askId]);

  await page.keyboard.press("ArrowDown");
  await expect(firstReply).toBeVisible();
  const field = front(page).getByRole("textbox", { name: "Your question" });
  await expect(field).toBeFocused();
  // An answer over SSE may arrive before the send request finishes. Closing
  // the composer then rebuilds the front card in the middle of the entrance.
  let acknowledge;
  const held = new Promise(resolve => { acknowledge = resolve; });
  await page.route("**/ask", async route => {
    const response = await route.fetch();
    await held;
    await route.fulfill({ response });
  });
  await field.fill("Will both themes ship eventually?");
  await expect(front(page).getByRole("button", { name: "Send question" })).toBeVisible();
  await page.keyboard.press("Enter");
  await expect.poll(async () => (await d.round(id)).dialog[1]?.ask).toBe("Will both themes ship eventually?");
  const [, { id: nextAskId }] = (await d.round(id)).dialog;
  await d.explain(id, "c1", "Yes, both themes are planned.", { askId: nextAskId });
  const secondReply = front(page).locator(".sw-explain").filter({ hasText: "Yes, both themes are planned." });
  await expect(secondReply).toBeVisible();
  acknowledge();
  await expect(field).toHaveCount(0);
  expect(await secondReply.evaluate(el => el.getAnimations().map(a => Math.round(a.currentTime)))).toEqual([80]);
  expect(await page.evaluate(() => window.arrivals)).toEqual([askId, nextAskId]);
  expect((await d.round(id)).swipe.answers).toEqual({});
});

test.describe("touch gestures", () => {
  test.use({ viewport: { width: 375, height: 667 }, hasTouch: true, isMobile: true });

  test("phone swipes choose either side and leave vertical movement for scrolling", async ({ page, browserName }) => {
    test.skip(browserName !== "chromium", "Sending touch moves and cancellation requires CDP.");
    const data = deck();
    data.cards[2].body = Array.from({ length: 20 }, (_, i) => `Offline requirement ${i + 1}. The app should work without internet.`).join("\n\n");
    const id = await open(page, data);
    const cdp = await page.context().newCDPSession(page);
    const touch = (type, touchPoints) => cdp.send("Input.dispatchTouchEvent", { type, touchPoints });
    const swipe = async (dx, dy = 0, end = "touchEnd") => {
      const box = await (dy ? front(page).locator(".sw-card-body") : front(page).getByRole("heading")).boundingBox();
      const x = box.x + box.width / 2;
      const y = box.y + box.height / 2;
      await touch("touchStart", [{ x, y }]);
      for (const step of [0.25, 0.5, 0.75, 1]) await touch("touchMove", [{ x: x + dx * step, y: y + dy * step }]);
      await touch(end, []);
    };
    await swipe(120, 0, "touchCancel");
    await expect(front(page)).toHaveAttribute("data-card", "c1");
    await expect(front(page)).not.toHaveClass(/dragging|fly-/);
    expect((await d.round(id)).swipe.answers).toEqual({});

    // Measure the heading once the cancelled drag has sprung back.
    await expect(front(page)).toHaveCSS("transform", "none");
    await swipe(120);
    await expect(front(page)).toHaveAttribute("data-card", "c2");
    await swipe(-120);
    await expect(front(page)).toHaveAttribute("data-card", "c3");

    const scrollBody = front(page).locator(".sw-card-body");
    await swipe(0, -135);
    await expect.poll(() => scrollBody.evaluate((el) => el.scrollTop)).toBeGreaterThan(30);
    await expect(front(page)).toHaveAttribute("data-card", "c3");
    await expect.poll(async () => Object.fromEntries(Object.entries((await d.round(id)).swipe.answers).map(([card, a]) => [card, a.side])))
      .toEqual({ c1: "right", c2: "left" });
    await page.getByRole("button", { name: "skip", exact: true }).tap();
    await expect(page.locator(".sw-end")).toBeVisible();
    await expect.poll(async () => (await d.round(id)).swipe.answers.c3?.side).toBe("skip");
  });
});

// Service workers can bypass page.route in WebKit.
const interceptedSaveTest = test.extend({ serviceWorkers: "block" });

interceptedSaveTest("on a phone history edits a specific saved answer from the end of the deck", async ({ page }) => {
  await page.setViewportSize(MOBILE);
  const id = await open(page);
  const target = await front(page).getByRole("button", { name: "Ask about this card" }).boundingBox();
  expect(target.width).toBeGreaterThanOrEqual(40);
  expect(target.height).toBeGreaterThanOrEqual(40);
  for (const [key, next] of [["ArrowRight", "c2"], ["ArrowLeft", "c3"]]) {
    await page.keyboard.press(key);
    await expect(front(page)).toHaveAttribute("data-card", next);
  }
  await page.keyboard.press("ArrowUp");
  await expect(page.locator(".sw-end")).toBeVisible();
  const history = page.getByRole("button", { name: /Review answers/ });
  await history.click();
  const modal = page.getByRole("dialog", { name: "Review answers" });
  await expect(modal.getByRole("listitem")).toHaveCount(3);
  await expect(modal.getByRole("listitem").first()).toContainText("Offline support?");
  const edit = modal.getByRole("button", { name: /Dark mode first.*Ship dark/ });
  await edit.click();
  await expect(front(page)).toHaveAttribute("data-card", "c1");
  await expect(front(page).getByText("Current answer")).toBeVisible();
  await front(page).getByRole("button", { name: "Cancel edit" }).click();
  await expect(page.locator(".sw-end")).toBeVisible();
  expect((await d.round(id)).swipe.answers.c1.side).toBe("right");

  const payloads = [];
  await page.route(`**/api/rounds/${id}/swipe`, (route) => {
    payloads.push(route.request().postDataJSON());
    return payloads.length === 1 ? route.abort() : route.continue();
  });
  await history.click();
  await edit.click();
  await page.keyboard.press("ArrowLeft");
  await expect(page.getByText("No connection to the agent: the answer wasn't saved")).toBeVisible();
  await expect(front(page)).toHaveAttribute("data-card", "c1");
  expect((await d.round(id)).swipe.answers.c1.side).toBe("right");
  await page.keyboard.press("ArrowLeft");
  await expect(page.locator(".sw-end")).toBeVisible();
  await expect.poll(async () => Object.fromEntries(Object.entries((await d.round(id)).swipe.answers).map(([card, a]) => [card, a.side])))
    .toEqual({ c1: "left", c2: "left", c3: "skip" });
  expect(payloads).toEqual([
    expect.objectContaining({ card: "c1", side: "left" }),
    expect.objectContaining({ card: "c1", side: "left" }),
  ]);
});

test("interrupted question and answer drafts keep their card and survive reload", async ({ page }) => {
  const id = await open(page);
  const ask = front(page).getByRole("textbox", { name: "Your question" });
  await page.keyboard.press("ArrowDown");
  await ask.fill("Does the dark theme use the same palette?");
  await page.keyboard.press("Escape");
  await page.keyboard.press("ArrowRight");
  await expect(front(page)).toHaveAttribute("data-card", "c2");
  await page.keyboard.press("ArrowDown");
  await expect(ask).toHaveValue("");
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "own answer", exact: true }).click();
  const own = front(page).getByRole("textbox", { name: "own answer" });
  await own.fill("Send a digest every two weeks.");

  await page.getByRole("button", { name: /Review answers/ }).click();
  await page.getByRole("dialog").getByRole("button", { name: /Dark mode first/ }).click();
  await expect(ask).toHaveValue("Does the dark theme use the same palette?");
  await page.reload();
  await expect(front(page)).toHaveAttribute("data-card", "c1");
  await expect(ask).toHaveValue("Does the dark theme use the same palette?");
  await front(page).getByRole("button", { name: "Cancel edit" }).click();
  await expect(front(page)).toHaveAttribute("data-card", "c2");
  await expect(own).toHaveValue("Send a digest every two weeks.");
  expect((await d.round(id)).swipe.answers.c1.side).toBe("right");
});

test("Finish does not count the saved answer being edited as unanswered", async ({ page }) => {
  await open(page);
  await page.keyboard.press("ArrowRight");
  await expect(front(page)).toHaveAttribute("data-card", "c2");
  await page.getByRole("button", { name: /Review answers/ }).click();
  await page.getByRole("dialog", { name: "Review answers" }).getByRole("button", { name: /Dark mode first/ }).click();
  await expect(front(page)).toHaveAttribute("data-card", "c1");
  await page.getByRole("button", { name: /Enough, build the brief/ }).click();
  await expect(page.getByRole("dialog", { name: "Finish the interview?" })).toContainText("1 answered, 2 cards left unanswered.");
});

test("on a phone choices stay on the card and the remaining actions have labels", async ({ page }) => {
  await page.setViewportSize(MOBILE);
  await open(page);
  const box = await front(page).boundingBox();
  expect(box.x).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width).toBeLessThanOrEqual(MOBILE.width);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(MOBILE.width);
  const keys = page.locator(".sw-keys");
  await expect(keys.getByRole("button")).toHaveCount(3);
  for (const action of ["skip", "own answer", "undo"]) {
    await expect(keys.getByRole("button", { name: action }).getByText(action)).toBeVisible();
  }
  await front(page).getByRole("button", { name: /Ship dark/ }).click();
  await expect(front(page)).toContainText("Weekly digest?");
  await front(page).getByRole("button", { name: /No digest/ }).click();
  await expect(front(page)).toContainText("Offline support?");
  await keys.getByRole("button", { name: "undo" }).click();
  await expect(front(page)).toContainText("Weekly digest?");
  await front(page).getByRole("button", { name: /No digest/ }).click();
  await expect(front(page)).toContainText("Offline support?");
  await keys.getByRole("button", { name: "own answer" }).click();
  await expect(front(page).getByRole("textbox", { name: "own answer" })).toBeVisible();
  await keys.getByRole("button", { name: "skip" }).click();
  await expect(page.locator(".sw-end")).toBeVisible();
});

test("the brief is on the page and the end screen is reached after the last card", async ({ page }) => {
  await open(page);
  await expect(page.locator("body")).toContainText("Phones first");
  await page.keyboard.press("ArrowRight");
  await expect(front(page)).toContainText("Weekly digest?");
  await page.keyboard.press("ArrowRight");
  await expect(front(page)).toContainText("Offline support?");
  await page.keyboard.press("ArrowRight");
  await expect(page.locator(".sw-end")).toBeVisible();
});

test("the submitted swipe receipt shows the updated card titles, answers, brief and note after reload", async ({ page }) => {
  const id = await open(page);
  await page.keyboard.press("ArrowRight");
  await expect(front(page)).toHaveAttribute("data-card", "c2");
  await d.patch(id, { set: { id: "c2", title: "How often should the digest arrive?" } });
  await expect(front(page)).toContainText("How often should the digest arrive?");
  await page.keyboard.press("Enter");
  await front(page).getByRole("textbox", { name: "own answer" }).fill("Every two weeks, if users opt in.");
  await front(page).getByRole("button", { name: "Answer", exact: true }).click();
  await expect(front(page)).toHaveAttribute("data-card", "c3");
  await page.keyboard.press("ArrowUp");
  await expect(page.locator(".sw-end")).toBeVisible();
  await page.getByRole("button", { name: /Enough, build the brief/ }).click();
  const confirm = page.getByRole("dialog", { name: "Finish the interview?" });
  await confirm.locator(".sw-note-input").fill("Keep the first release small.");
  await confirm.locator(".btn.primary").click();

  const checkReceipt = async () => {
    const receipt = page.locator(".done-view");
    await expect(receipt.getByRole("heading", { name: "What you answered" })).toBeVisible();
    const rows = receipt.locator(".sum-row");
    await expect(rows).toHaveCount(3);
    await expect(rows.nth(0)).toContainText("Dark mode first?");
    await expect(rows.nth(0)).toContainText("Ship dark");
    await expect(rows.nth(1)).toContainText("How often should the digest arrive?");
    await expect(rows.nth(1)).toContainText("Every two weeks, if users opt in.");
    await expect(rows.nth(2)).toContainText("Skipped");
    await expect(receipt).toContainText("Phones first");
    await expect(receipt).toContainText("Keep the first release small.");
  };
  await checkReceipt();
  await page.reload();
  await checkReceipt();
});

test("cards the agent changed come back at the end with the old answer preselected", async ({ page }) => {
  const id = await open(page);
  await page.keyboard.press("ArrowRight");
  await expect(front(page)).toContainText("Weekly digest?");
  await d.patch(id, { set: { id: "c1", title: "Dark mode first, really?" } }, { reason: "the plan moved" });
  await page.keyboard.press("ArrowLeft");
  await expect(front(page)).toContainText("Offline support?");
  await page.keyboard.press("ArrowLeft");
  await expect(front(page)).toContainText("Dark mode first, really?");
  await expect(front(page)).toHaveClass(/recheck/);
  await expect(front(page).locator(".sw-recheck")).toContainText("the plan moved");
  await expect(front(page)).toHaveAttribute("data-pre", "right");
  await front(page).locator("button[data-act=keep]").click();
  await expect(page.locator(".sw-end")).toBeVisible();
  const a = await until(async () => {
    const r = await d.round(id);
    return r.swipe?.answers?.c1 && !(r.view?.stale ?? []).includes("c1") ? r.swipe.answers : null;
  });
  expect(JSON.stringify(a.c1)).toContain("right");
});

interceptedSaveTest("a second answer advances through rechecks while the first change is pending", async ({ page }) => {
  const id = await open(page);
  for (const key of ["ArrowRight", "ArrowLeft", "ArrowLeft"]) await page.keyboard.press(key);
  await expect.poll(async () => Object.keys((await d.round(id)).swipe.answers)).toHaveLength(3);
  await d.patch(id, [
    { set: { id: "c1", title: "Dark mode first, really?" } },
    { set: { id: "c2", title: "Weekly digest, really?" } },
  ], { reason: "the plan moved" });
  await expect(front(page)).toHaveAttribute("data-card", "c1");

  let release;
  let rejectFirstChange = true;
  const gate = new Promise(resolve => { release = resolve; });
  await page.route("**/swipe", async route => {
    if (route.request().postDataJSON().card === "c1" && rejectFirstChange) {
      rejectFirstChange = false;
      await gate;
      await route.fulfill({ status: 503, json: { error: "retry" } });
    } else await route.continue();
  });
  try {
    await page.keyboard.press("ArrowLeft");
    await page.keyboard.press("ArrowRight");
    await expect(page.locator(".sw-end")).toBeVisible({ timeout: 1_500 });
    await expect.poll(async () => (await d.round(id)).swipe.answers.c2?.side).toBe("right");
  } finally {
    release();
  }
  await expect(front(page)).toHaveAttribute("data-card", "c1");
  await expect(front(page)).toHaveAttribute("data-pre", "right");
  await page.keyboard.press("ArrowLeft");
  await expect(page.locator(".sw-end")).toBeVisible();
  await expect.poll(async () => (await d.round(id)).swipe.answers.c1?.side).toBe("left");
});

test("a removed card the user already saw becomes a ghost that can be restored", async ({ page }) => {
  const id = await open(page);
  await page.keyboard.press("ArrowRight");
  await expect(front(page)).toContainText("Weekly digest?");
  await d.patch(id, { remove: "c1" }, { reason: "no longer relevant" });
  const ghosts = page.locator(".sw-ghosts");
  await expect(ghosts).toContainText("Dark mode first?");
  await ghosts.getByRole("button").click();
  await expect(page.locator(".sw-ghosts")).toHaveCount(0);
  const view = await until(async () => {
    const r = await d.round(id);
    return (r.view?.ghosts ?? []).length === 0 && r.swipe?.answers?.c1 ? r : null;
  });
  expect(view).toBeTruthy();
});

test("push goes through the patch engine on a swipe round", async ({ page }) => {
  await page.addInitScript(() => {
    const listen = EventSource.prototype.addEventListener;
    EventSource.prototype.addEventListener = function (type, listener, ...options) {
      if (type !== "deck") return listen.call(this, type, listener, ...options);
      return listen.call(this, type, (event) => {
        if (event.data.includes("Pushed card?") && !window.pushDelivered) {
          window.deliverPush ||= () => listener(event);
        } else listener(event);
      }, ...options);
    };
  });
  const id = await open(page);
  const out = await d.push(id, { add: [{ id: "n1", title: "Pushed card?", left: { label: "No" }, right: { label: "Yes" } }], position: "next", reason: "pushed" });
  expect(out.added).toBe(1);
  await expect.poll(() => page.evaluate(() => Boolean(window.deliverPush))).toBe(true);
  await page.evaluate(() => {
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }));
    window.pushDelivered = true;
    window.deliverPush();
  });
  await expect(front(page)).toContainText("Pushed card?");
  // The patch engine marks the card new with the push's reason; the old push path had no such view.
  const item = (await d.round(id)).swipe.view.items.find((e) => e.id === "n1");
  expect(item).toMatchObject({ state: "new", reason: "pushed" });
});

test("a patch on a swipe round is accepted, not refused with 409", async ({ page }) => {
  const id = await open(page);
  const r = await d.call("POST", `/api/rounds/${id}/patch`, { ops: [{ add: { item: { id: "n2", title: "Patched in?", left: { label: "No" }, right: { label: "Yes" } } } }] });
  expect(r.status).toBe(200);
  for (const next of ["Weekly digest?", "Offline support?", "Patched in?"]) {
    await page.keyboard.press("ArrowRight");
    await expect(front(page)).toContainText(next);
  }
});

test("cards shown on screen are reported as seen: POST /api/rounds/:id/seen {ids}", async ({ page }) => {
  const id = await d.open(deck(), { mode: "swipe" });
  const reqs = [];
  page.on("request", (r) => {
    if (r.method() === "POST" && r.url().includes(`/api/rounds/${id}/seen`)) reqs.push(r.postDataJSON());
  });
  await page.goto(d.url(id));
  await front(page).waitFor();
  await expect.poll(() => reqs.flatMap((b) => b.ids)).toContain("c1");
  await page.keyboard.press("ArrowRight");
  await expect(front(page)).toContainText("Weekly digest?");
  await expect.poll(() => reqs.flatMap((b) => b.ids)).toContain("c2");
  const seen = await until(async () => {
    const r = await d.round(id);
    return r.view?.seen?.includes("c2") ? r.view.seen : null;
  });
  expect(seen).toEqual(expect.arrayContaining(["c1", "c2"]));
});

// ---- scrolls inside a card

const LONG = "https://example.com/a/path/that/never/breaks/" + "segment_".repeat(14);
const wideCard = {
  id: "w1",
  title: `Ship ${"Unbreakable_identifier_".repeat(4)}?`,
  body: `| Plan | Price | Seats | Storage | History | Support |\n|---|---|---|---|---|---|\n| Free | $0 | 3 | 1 GB | 7 days | community |\n\n${LONG}`,
  code: { lang: "sql", text: `CREATE INDEX CONCURRENTLY reminders_fire_at_tz_idx ON reminders USING btree (fire_at, tz) INCLUDE (user_id, board_id, task_id) WHERE fire_at IS NOT NULL;\n${Array.from({ length: 40 }, (_, i) => `-- line ${i}`).join("\n")}` },
  left: { label: "Generous", table: { columns: ["Limit", "Free", "Pro", "Team", "Enterprise"], rows: [["Boards per workspace", "5", "unlimited", "unlimited", "unlimited_with_a_long_token"], ...Array.from({ length: 12 }, (_, i) => [`Limit ${i}`, "1", "2", "3", "4"])] } },
  right: { label: "An_answer_label_without_any_spaces_that_goes_on_and_on", detail: LONG },
};

// Every box inside the front card that scrolls, or hides what does not fit, sideways; and every box other than the card's body that scrolls down.
const scrollers = (page) =>
  page.evaluate(() => {
    const card = document.querySelector(".sw-card.front");
    const body = card.querySelector(".sw-card-body");
    const out = [];
    for (const el of [card, ...card.querySelectorAll("*")]) {
      if (el.closest(".sw-stamp")) continue;
      const cs = getComputedStyle(el);
      const name = `${el.tagName.toLowerCase()}.${String(el.className).split(" ")[0]}`;
      if (cs.overflowX !== "visible" && el.scrollWidth - el.clientWidth > 1) out.push(`${name} sideways +${el.scrollWidth - el.clientWidth}`);
      // a box that hides what is below its edge counts too: that content cannot be reached at all
      if (el !== body && cs.overflowY !== "visible" && el.scrollHeight - el.clientHeight > 1) out.push(`${name} down +${el.scrollHeight - el.clientHeight}`);
    }
    return out;
  });

for (const [name, size] of [["a desktop", { width: 1440, height: 900 }], ["a phone", MOBILE]]) {
  test(`on ${name} a card never scrolls sideways and nothing inside it scrolls on its own: code, tables and long words wrap`, async ({ page }) => {
    await page.setViewportSize(size);
    await open(page, { cards: [wideCard, ...deck().cards] });
    await expect(front(page).locator(".code")).toBeVisible();
    expect(await scrollers(page)).toEqual([]);
    expect(await page.evaluate(() => document.scrollingElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(0);
  });
}

test("a card with code, two answers and a reason fits a laptop window without scrolling", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 780 });
  const card = { id: "f1", section: "Reminders", title: "Store reminder times in UTC?", tldr: "One line of context under the title.", why: "It decides the schema.", then: "The migration follows.", code: { lang: "sql", text: "ALTER TABLE reminders\n  ADD COLUMN fire_at timestamptz NOT NULL,\n  ADD COLUMN tz text NOT NULL;" }, left: { label: "UTC plus the zone", detail: "Moves with daylight saving" }, right: { label: "Local time only", detail: "Breaks when the user travels" }, recommended: "left", reason: "the zone is one more column" };
  await open(page, { cards: [card, ...deck().cards] });
  await expect(front(page).locator(".code")).toBeVisible();
  const over = await front(page).locator(".sw-card-body").evaluate((b) => b.scrollHeight - b.clientHeight);
  expect(over).toBeLessThanOrEqual(1);
});

test("on a phone the folded brief opens below its bar and can be read", async ({ page }) => {
  await page.setViewportSize(MOBILE);
  await open(page);
  await page.locator(".sw-brief-toggle").click();
  const item = page.locator(".sw-brief-body .sw-item").first();
  await expect(item).toBeVisible();
  // visible to the eye, not only in the tree: the point in the middle of the line belongs to the line
  const onTop = await item.evaluate((el) => {
    const r = el.getBoundingClientRect();
    return el.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2));
  });
  expect(onTop).toBe(true);
});

test("Back returns exactly one card when deck updates arrive after the answer response", async ({ page }) => {
  await page.addInitScript(() => {
    const listen = EventSource.prototype.addEventListener;
    EventSource.prototype.addEventListener = function (type, listener, ...options) {
      if (type !== "deck") return listen.call(this, type, listener, ...options);
      return listen.call(this, type, event => {
        if (window.lateDeck) window.lateDeck.push(() => listener(event));
        else listener(event);
      }, ...options);
    };
  });
  const id = await open(page);
  await page.locator(".sw-key.right").click();
  await expect(front(page)).toHaveAttribute("data-card", "c2");
  await page.evaluate(() => { window.lateDeck = []; });
  await page.locator(".sw-key.right").click();
  await expect(front(page)).toHaveAttribute("data-card", "c3");
  await page.locator(".sw-key.undo").click();
  await expect(front(page)).toHaveAttribute("data-card", "c2");
  await expect.poll(async () => Object.keys((await d.round(id)).swipe.answers)).toEqual(["c1"]);
  await expect.poll(() => page.evaluate(() => window.lateDeck.length)).toBeGreaterThanOrEqual(2);
  await page.evaluate(() => {
    const events = window.lateDeck;
    window.lateDeck = null;
    for (const deliver of events) deliver();
  });
  await expect(front(page)).toHaveAttribute("data-card", "c2");
  await page.keyboard.press("Backspace");
  await expect(front(page)).toHaveAttribute("data-card", "c1");
});

interceptedSaveTest("a failed Back keeps the round open when Finish is already waiting", async ({ page }) => {
  const id = await open(page);
  await page.locator(".sw-key.right").click();
  await expect(front(page)).toHaveAttribute("data-card", "c2");
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  await page.route("**/swipe", async route => {
    await gate;
    await route.fulfill({ status: 503, json: { error: "retry" } });
  });
  await page.locator(".sw-key.undo").click();
  await expect(front(page)).toHaveAttribute("data-card", "c1");
  await page.locator(".sw-stop").click();
  await page.locator(".sw-finish .btn.primary").click();
  release();
  await expect(front(page)).toHaveAttribute("data-card", "c2");
  expect((await d.round(id)).status).toBe("pending");
});
test("on a Russian phone, finishing a reopened own answer requires an explicit draft choice", async ({ page }, testInfo) => {
  await page.setViewportSize(MOBILE);
  const id = await d.open(deck(), { mode: "swipe" });
  await page.goto(`${d.origin}/?lang=ru#r=${id}`);
  await expect(front(page)).toHaveAttribute("data-card", "c1");
  await page.keyboard.press("Enter");
  const own = front(page).getByRole("textbox", { name: "свой ответ" });
  await own.fill("Тёмная тема во втором релизе.");
  await front(page).getByRole("button", { name: "Ответить", exact: true }).click();
  await expect(front(page)).toHaveAttribute("data-card", "c2");
  await page.keyboard.press("ArrowRight");
  await expect(front(page)).toHaveAttribute("data-card", "c3");
  await page.keyboard.press("ArrowUp");
  await expect(page.locator(".sw-end")).toBeVisible();
  await page.getByRole("button", { name: /История ответов/ }).click();
  await page.getByRole("dialog", { name: "История ответов" }).getByRole("button", { name: /Dark mode first/ }).click();
  const draft = "Тёмная тема в первом релизе.";
  await own.fill(draft);
  await page.keyboard.press("Control+Enter");
  const confirm = page.getByRole("dialog", { name: "Завершить опрос?" });
  await expect(confirm.getByRole("heading", { name: "Несохранённый ответ" })).toBeVisible();
  await expect(confirm).toContainText(draft);
  await expect(confirm.getByRole("button", { name: "Завершить", exact: true })).toHaveCount(0);
  await expect(confirm.getByRole("heading", { name: "Завершить опрос?" })).toBeFocused();
  await page.keyboard.press("Enter");
  await page.keyboard.press("Meta+Enter");
  await page.keyboard.press("Shift+Tab");
  await expect(confirm.getByRole("button", { name: "Продолжить", exact: true })).toBeFocused();
  expect((await d.round(id)).swipe.answers.c1.text).toBe("Тёмная тема во втором релизе.");
  await confirm.getByRole("button", { name: "Вернуться к черновику" }).click();
  await expect(own).toBeFocused();
  await expect(own).toHaveValue(draft);

  await page.getByRole("button", { name: /Хватит, собрать бриф/ }).click();
  await confirm.getByRole("button", { name: "Сохранить ответ" }).click();
  const decisions = confirm.getByRole("region", { name: "Решения" });
  const skipped = confirm.getByRole("region", { name: "Пропущено · 1" });
  await expect(confirm).toContainText("Отвечено 2.");
  await expect(decisions.getByRole("listitem")).toHaveCount(2);
  await expect(decisions).toContainText(draft);
  await expect(skipped.getByRole("listitem")).toHaveText("Offline support?");
  expect(await confirm.evaluate((el) => el.scrollWidth)).toBeLessThanOrEqual(MOBILE.width);
  const submit = confirm.getByRole("button", { name: "Завершить", exact: true });
  await expect(submit).toBeEnabled();
  await page.screenshot({ path: testInfo.outputPath("swipe-review-mobile.png"), animations: "disabled" });
  await submit.click();
  const receipt = page.locator(".done-view");
  await expect(receipt).toContainText(draft);
  const result = (await d.round(id)).result;
  expect(result.answers.c1).toMatchObject({ side: "own", label: draft });
  expect(result.answers.c3).toMatchObject({ side: "skip" });
});

test("keeping the previous answer previews it and preserves the draft if the user goes back", async ({ page }) => {
  const id = await open(page);
  await page.keyboard.press("ArrowRight");
  await expect(front(page)).toHaveAttribute("data-card", "c2");
  await page.getByRole("button", { name: /Review answers/ }).click();
  await page.getByRole("dialog", { name: "Review answers" }).getByRole("button", { name: /Dark mode first/ }).click();
  await page.keyboard.press("Enter");
  const own = front(page).getByRole("textbox", { name: "own answer" });
  await own.fill("Keep my custom theme draft.");
  const stop = page.getByRole("button", { name: /Enough, build the brief/ });
  await stop.click();
  const review = page.getByRole("dialog", { name: "Finish the interview?" });
  await review.getByRole("button", { name: "Keep previous answer" }).click();
  await expect(review.getByRole("region", { name: "Decisions" })).toContainText("Ship dark");
  await review.getByRole("button", { name: "Keep going" }).click();
  await expect(stop).toBeFocused();
  await expect(own).toHaveValue("Keep my custom theme draft.");
  await stop.click();
  await review.getByRole("button", { name: "Keep previous answer" }).click();
  await review.getByRole("button", { name: "Finish", exact: true }).click();
  await expect(page.locator(".done-view")).toContainText("Ship dark");
  expect((await d.round(id)).result.answers.c1).toMatchObject({ side: "right", label: "Ship dark" });
});

test("the agent's Finish banner and end card both open review before sending", async ({ page }) => {
  const id = await open(page, { cards: deck().cards.slice(0, 1) });
  await d.push(id, { done: true });
  await page.locator(".sw-banner").getByRole("button", { name: "Finish" }).click();
  const review = page.getByRole("dialog", { name: "Finish the interview?" });
  await expect(review).toBeVisible();
  await page.keyboard.press("Escape");
  await page.keyboard.press("ArrowRight");
  const end = page.locator(".sw-end");
  await expect(end).toBeVisible();
  await end.getByRole("button", { name: "Finish" }).focus();
  await page.keyboard.press("Enter");
  await expect(review.getByRole("region", { name: "Decisions" })).toContainText("Ship dark");
  expect((await d.round(id)).status).toBe("pending");
});

interceptedSaveTest("a failed draft save can be retried without losing what was typed", async ({ page }) => {
  const id = await open(page);
  const own = front(page).getByRole("textbox", { name: "own answer" });
  await page.keyboard.press("Enter");
  await own.fill("Let the system choose the theme.");
  await page.route(`**/api/rounds/${id}/swipe`, (route) => route.abort(), { times: 1 });
  await page.getByRole("button", { name: /Enough, build the brief/ }).click();
  const review = page.getByRole("dialog", { name: "Finish the interview?" });
  await review.getByRole("button", { name: "Save answer" }).click();
  await expect(review.getByRole("status")).toHaveText("Couldn’t save. Try again.");
  await expect(review).toContainText("Let the system choose the theme.");
  expect((await d.round(id)).swipe.answers).toEqual({});
  await review.getByRole("button", { name: "Save answer" }).click();
  await expect(review.getByRole("region", { name: "Decisions" })).toContainText("Let the system choose the theme.");
  expect((await d.round(id)).swipe.answers.c1.text).toBe("Let the system choose the theme.");
});

interceptedSaveTest("a concurrent answer after preview verification requires another review and keeps the note", async ({ page }) => {
  const id = await open(page);
  await page.keyboard.press("ArrowRight");
  await expect(front(page)).toHaveAttribute("data-card", "c2");
  await page.keyboard.press("Escape");
  const review = page.getByRole("dialog", { name: "Finish the interview?" });
  await review.getByRole("textbox", { name: "Add a note" }).fill("Keep this note on a retry.");
  await page.route(`**/api/rounds/${id}/submit`, async (route) => {
    await d.must("POST", `/api/rounds/${id}/swipe`, { card: "c1", side: "left" });
    await route.continue();
  }, { times: 1 });
  await review.getByRole("button", { name: "Finish", exact: true }).click();
  await expect(review.getByRole("status")).toHaveText("The interview changed. Check the preview again.");
  await expect(review.getByRole("region", { name: "Decisions" })).toContainText("Light only");
  await expect(review.getByRole("textbox", { name: "Add a note" })).toHaveValue("Keep this note on a retry.");
  expect((await d.round(id)).status).toBe("pending");
  await review.getByRole("button", { name: "Finish", exact: true }).click();
  await expect(page.locator(".done-view")).toContainText("Keep this note on a retry.");
  expect((await d.round(id)).result.answers.c1.label).toBe("Light only");
});

for (const changed of ["brief", "goal"]) {
  interceptedSaveTest(`a changed ${changed} during Finish needs a second confirmation on a phone`, async ({ page }, testInfo) => {
    await page.setViewportSize(MOBILE);
    const brief = [
      { kind: "decision", text: "Do not publish." },
      { kind: "risk", text: "The test data might be visible." },
      { kind: "problem", text: "There is no sign-off." },
      { kind: "open", text: "Who owns the review?" },
      { kind: "note", text: "Use the test environment." },
    ];
    const goal = "Plan a private test.";
    const id = await open(page, { goal, brief });
    await page.keyboard.press("ArrowRight");
    await expect(front(page)).toHaveAttribute("data-card", "c2");
    await page.getByRole("button", { name: /Review answers/ }).click();
    await page.getByRole("dialog", { name: "Review answers" }).getByRole("button", { name: /Dark mode first/ }).click();
    await page.keyboard.press("Enter");
    const own = front(page).getByRole("textbox", { name: "own answer" });
    await own.fill("Wait until the launch review.");
    await page.getByRole("button", { name: /Enough, build the brief/ }).click();
    const review = page.getByRole("dialog", { name: "Finish the interview?" });
    await review.getByRole("button", { name: "Keep previous answer" }).click();
    const note = review.getByRole("textbox", { name: "Add a note" });
    await note.fill("Keep the pilot small.");

    const updatedBrief = changed === "brief" ? [{ kind: "decision", text: "Publish immediately." }, ...brief.slice(1)] : brief;
    const updatedGoal = changed === "goal" ? "Prepare a public rollout." : goal;
    await page.route(`**/api/rounds/${id}`, async (route) => {
      await d.push(id, changed === "brief" ? { brief: updatedBrief } : { goal: updatedGoal });
      await route.continue();
    }, { times: 1 });
    const finish = review.getByRole("button", { name: "Finish", exact: true });
    await finish.click();
    const revision = review.getByRole("status").filter({ hasText: "The interview changed. Check the preview again." });
    await expect(revision.or(page.locator(".done-view")).first()).toBeVisible();
    expect(await d.round(id), "updated brief must not be sent on the first click").toMatchObject({ status: "pending" });
    await expect(revision).toBeVisible();

    const finalBrief = review.getByRole("region", { name: "Brief" });
    await expect(finalBrief).toContainText(updatedGoal);
    for (const { text } of updatedBrief) await expect(finalBrief).toContainText(text);
    if (changed === "brief") await expect(finalBrief).not.toContainText(brief[0].text);
    if (changed === "goal") await expect(finalBrief).not.toContainText(goal);
    await expect(note).toHaveValue("Keep the pilot small.");
    await expect(review.getByRole("region", { name: "Decisions", exact: true })).toContainText("Ship dark");
    expect(await review.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
    if (changed === "brief") {
      await page.screenshot({ path: testInfo.outputPath("updated-brief-mobile.png"), animations: "disabled" });
    }
    await review.getByRole("button", { name: "Keep going" }).click();
    await expect(own).toHaveValue("Wait until the launch review.");

    await page.getByRole("button", { name: /Enough, build the brief/ }).click();
    await review.getByRole("button", { name: "Keep previous answer" }).click();
    await expect(note).toHaveValue("Keep the pilot small.");
    await finish.click();
    await expect(page.locator(".done-view")).toContainText(updatedBrief[0].text);
    const { result } = await d.round(id);
    expect(result).toMatchObject({ goal: updatedGoal, brief: updatedBrief, note: "Keep the pilot small.", answers: { c1: { side: "right", label: "Ship dark" } } });
  });
}

test("the Swipe finish preview omits empty sections without printing placeholders", async ({ page }) => {
  await page.setViewportSize(MOBILE);
  await open(page, { goal: "", brief: [] });
  const preview = page.locator(".sw-finish-preview");
  const check = async (count) => {
    await page.keyboard.press("Control+Enter");
    await expect(preview).toBeVisible();
    await expect(preview.locator("section")).toHaveCount(count);
    expect(await preview.innerText()).not.toMatch(/null|undefined/);
    await page.getByRole("button", { name: "Keep going" }).click();
  };
  await check(0);
  await page.keyboard.press("ArrowRight");
  await expect(front(page)).toHaveAttribute("data-card", "c2");
  await check(1);
  await page.keyboard.press("ArrowUp");
  await expect(front(page)).toHaveAttribute("data-card", "c3");
  await check(2);
});

test("a brief update in the open review asks the reader to review it again", async ({ page }) => {
  await page.setViewportSize(MOBILE);
  const id = await d.open(deck({ brief: [{ kind: "risk", text: "Staging could be public." }] }), { mode: "swipe" });
  await page.goto(`${d.origin}/?lang=ru#r=${id}`);
  await expect(front(page)).toBeVisible();
  await page.getByRole("button", { name: /Хватит, собрать бриф/ }).click();
  const review = page.getByRole("dialog", { name: "Завершить опрос?" });
  const brief = review.getByRole("region", { name: "Бриф", exact: true });
  await expect(brief).toContainText("Staging could be public.");
  const finish = review.getByRole("button", { name: "Завершить", exact: true });
  await finish.focus();
  await d.push(id, { brief: [{ kind: "risk", text: "Production could be public." }] });
  const update = review.getByRole("button", { name: "Проверить обновлённый бриф" });
  await expect(update).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(brief).toContainText("Production could be public.");
  await expect(brief.getByText("Цель")).toBeVisible();
  await expect(review.getByRole("heading", { name: "Завершить опрос?" })).toBeFocused();
  expect((await d.round(id)).status).toBe("pending");
  await finish.click();
  await expect(page.locator(".done-view")).toContainText("Production could be public.");
});

test("the Swipe API refuses a stale completion or draft save and accepts the current sequence", async () => {
  const id = await d.open(deck(), { mode: "swipe" });
  const round = `/api/rounds/${id}`;
  const { seq } = await d.round(id);
  await d.must("POST", `${round}/swipe`, { card: "c1", side: "left" });
  const save = await d.call("POST", `${round}/swipe`, { card: "c1", side: "own", text: "Stale draft.", swipeSeq: seq });
  const finish = await d.call("POST", `${round}/submit`, { swipeSeq: seq });
  for (const response of [save, finish]) expect(response).toMatchObject({ status: 409, data: { swipeChanged: true } });
  const latest = await d.round(id);
  expect(latest.status).toBe("pending");
  expect(latest.swipe.answers.c1.side).toBe("left");
  const result = await d.must("POST", `${round}/submit`, { swipeSeq: latest.seq });
  expect(result.result.answers.c1).toMatchObject({ side: "left", label: "Light only" });
});
