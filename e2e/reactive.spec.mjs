import { readFileSync } from "node:fs";
import { createServer, request } from "node:http";
import { test, expect } from "@playwright/test";
import { startDecide, spec } from "./helpers.mjs";
import { card, openRound, opt } from "./ui.mjs";

let d;
test.beforeAll(async () => {
  d = await startDecide({ name: "reactive" });
});
test.afterAll(async () => d?.stop());

const filler = (n) => Array.from({ length: n }, (_, i) => ({ id: `f${i}`, type: "text", title: `Filler ${i}?`, why: "Makes the page long." }));

async function gateFirstEvents(page) {
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  await page.route("**/api/events?*", async (route) => {
    await gate;
    await route.continue();
  }, { times: 1 });
  return release;
}

test("a patch before the first event stream reaches the open round without interrupting input", async ({ page }) => {
  const id = await d.open(spec());
  const release = await gateFirstEvents(page);
  const field = card(page, "name").locator("textarea.answer-text");
  try {
    await openRound(page, d, id);
    await field.fill("An unfinished thought");
    const tabs = card(page, "tabs");
    await expect(tabs).not.toHaveClass(/st-ghost/);
    await d.patch(id, { ghost: "tabs" }, { reason: "The scope narrowed" });
    await expect(tabs).not.toHaveClass(/st-ghost/);
  } finally {
    release();
  }

  await expect(card(page, "tabs")).toHaveClass(/st-ghost/);
  await expect(card(page, "tabs").locator(".q-state")).toContainText("The scope narrowed");
  await expect(field).toBeFocused();
  await expect(field).toHaveValue("An unfinished thought");
});

test("an answer from another tab before the first event stream is recovered", async ({ page, context }) => {
  const id = await d.open(spec());
  const release = await gateFirstEvents(page);
  try {
    await openRound(page, d, id);
    const other = await context.newPage();
    await openRound(other, d, id);
    const saved = other.waitForResponse((response) => response.url().endsWith(`/api/rounds/${id}/answer`));
    await opt(other, "db", "sqlite").click();
    expect((await saved).ok()).toBe(true);
    await expect(opt(page, "db", "sqlite")).toHaveAttribute("aria-checked", "false");
  } finally {
    release();
  }
  await expect(opt(page, "db", "sqlite")).toHaveAttribute("aria-checked", "true");
});

test("a remote answer that ghosts another question still reaches this tab", async ({ page, context }) => {
  const id = await d.open(spec({ rules: [{ when: { question: "db", in: ["sqlite"] }, do: [{ ghost: ["tabs"] }] }] }));
  const stream = page.waitForResponse((response) => new URL(response.url()).pathname === "/api/events");
  await openRound(page, d, id);
  await stream;
  const other = await context.newPage();
  await openRound(other, d, id);
  await opt(other, "db", "sqlite").click();
  await expect(card(page, "tabs")).toHaveClass(/st-ghost/);
  await expect(opt(page, "db", "sqlite")).toHaveAttribute("aria-checked", "true");
});

// A loopback relay lets a test hold real responses or drop a streaming socket at an exact point.
async function roundProxy({ beforeRequest, beforeResponse } = {}) {
  const target = new URL(d.origin);
  const proxy = createServer(async (req, res) => {
    await beforeRequest?.(req, res);
    if (res.destroyed || res.writableEnded) return;
    const upstream = request({ hostname: target.hostname, port: target.port, path: req.url, method: req.method,
      headers: { ...req.headers, host: target.host, ...(req.headers.origin && { origin: d.origin }) } }, async (response) => {
      await beforeResponse?.(req);
      if (res.destroyed) return;
      res.writeHead(response.statusCode, response.headers);
      response.pipe(res);
    });
    res.on("close", () => upstream.destroy());
    upstream.on("error", () => res.destroy());
    req.pipe(upstream);
  });
  await new Promise((resolve) => proxy.listen(0, "127.0.0.1", resolve));
  return {
    url: (id) => `http://127.0.0.1:${proxy.address().port}/#r=${id}`,
    close() {
      proxy.closeAllConnections();
      return new Promise((resolve) => proxy.close(resolve));
    },
  };
}

for (const [failure, status, body] of [["a temporary outage", 503, "{}"], ["truncated JSON", 200, '{"id":']]) {
  test(`an interrupted catch-up recovers answers and conditional questions after ${failure}`, async ({ page }) => {
    const id = await d.open(spec({ rules: [{ when: { question: "db", in: ["sqlite"] }, do: [{ ghost: ["tabs"] }] }] }));
    let release;
    let reads = 0;
    const gate = new Promise((resolve) => { release = resolve; });
    const proxy = await roundProxy({ async beforeRequest(req, res) {
      if (req.url.startsWith("/api/events?")) await gate;
      if (req.url === `/api/rounds/${id}` && ++reads === 2) {
        res.writeHead(status, { "content-type": "application/json", "cache-control": "no-store" });
        res.end(body);
      }
    } });
    try {
      await openRound(page, proxy, id);
      await d.answer(id, "db", { selected: ["sqlite"] });
      await expect(opt(page, "db", "sqlite")).toHaveAttribute("aria-checked", "false");
      release();
      await expect(opt(page, "db", "sqlite")).toHaveAttribute("aria-checked", "true");
      await expect(card(page, "tabs")).toHaveClass(/st-ghost/);
      expect(reads).toBe(3);
    } finally {
      release();
      await proxy.close();
    }
  });
}

test("reconnecting fetches the active questions round once", async ({ page }) => {
  const id = await d.open(spec());
  let connections = 0;
  let reads = 0;
  let disconnect;
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  const proxy = await roundProxy({ async beforeRequest(req, res) {
    if (req.url.startsWith("/api/events?")) {
      if (++connections === 1) disconnect = () => res.destroy();
      else await gate;
    }
    if (req.url === `/api/rounds/${id}`) reads++;
  } });
  try {
    const stream = page.waitForResponse((response) => new URL(response.url()).pathname === "/api/events");
    await openRound(page, proxy, id);
    await stream;
    disconnect();
    await expect.poll(() => connections).toBe(2);
    await d.patch(id, { ghost: "tabs" });
    release();
    await expect(card(page, "tabs")).toHaveClass(/st-ghost/);
    expect(reads).toBe(2); // Initial load and one shared refresh.
  } finally {
    release();
    await proxy.close();
  }
});

test("a delayed catch-up response cannot overwrite a newer streamed view", async ({ page }) => {
  const id = await d.open(spec());
  const routePath = `/api/rounds/${id}`;
  let releaseEvents;
  let releaseSnapshot;
  const holdEvents = new Promise((resolve) => { releaseEvents = resolve; });
  const holdSnapshot = new Promise((resolve) => { releaseSnapshot = resolve; });
  let reads = 0;
  let snapshotReady = false;
  const proxy = await roundProxy({
    async beforeRequest(req) { if (req.url.startsWith("/api/events?")) await holdEvents; },
    async beforeResponse(req) {
      if (req.url !== routePath || ++reads !== 2) return;
      snapshotReady = true;
      await holdSnapshot;
    },
  });
  try {
    await openRound(page, proxy, id);
    await d.patch(id, { set: { id: "db", title: "Which database for staging?" } });
    releaseEvents();
    await expect.poll(() => snapshotReady).toBe(true);
    await d.patch(id, { set: { id: "db", title: "Which database for production?" } });
    const title = card(page, "db").locator(".q-title");
    await expect(title).toHaveText("Which database for production?");
    const returned = page.waitForResponse((response) => new URL(response.url()).pathname === routePath);
    releaseSnapshot();
    await (await returned).finished();
    await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    await expect(title).toHaveText("Which database for production?");
  } finally {
    releaseEvents();
    releaseSnapshot();
    await proxy.close();
  }
});

test("a ghost patch greys the question out with its reason and one click brings it back", async ({ page }) => {
  const id = await d.open(spec());
  await openRound(page, d, id);
  await d.patch(id, { ghost: "tabs" }, { reason: "No pages are needed for the demo" });
  const tabs = card(page, "tabs");
  await expect(tabs).toHaveClass(/st-ghost/);
  await expect(tabs.locator(".q-state")).toContainText("No pages are needed for the demo");
  await expect(tabs.locator(".state-badge")).toHaveText("Not relevant");
  await expect(tabs.locator(".state-reason")).toHaveText("No pages are needed for the demo");
  await tabs.locator('[data-act="restore"]').click();
  await expect(tabs).not.toHaveClass(/st-ghost/);
  await expect(tabs.locator(".q-state")).toHaveCount(0);
});

test("a ghost question leaves the count in the header and the footer", async ({ page }) => {
  const id = await d.open(spec());
  await openRound(page, d, id);
  await d.patch(id, { ghost: "tabs" }, { reason: "Not needed" });
  await expect(card(page, "tabs")).toHaveClass(/st-ghost/);
  await expect(page.locator("#bar .bar-count")).toHaveText("0 of 2 decided", { timeout: 2000 });
});

test("a reworded question is marked changed with its reason and what it was", async ({ page }) => {
  const id = await d.open(spec());
  await openRound(page, d, id);
  await d.patch(id, { set: { id: "db", title: "Which database for production?" } }, { reason: "Scope moved to production" });
  const db = card(page, "db");
  await expect(db).toHaveClass(/st-changed/);
  await expect(db.locator(".q-state")).toContainText("Scope moved to production");
  await db.locator('[data-act="was"]').click();
  await expect(db.locator(".state-was")).toContainText("Which database?");
});

test("a reworded question shows its new title", async ({ page }) => {
  const id = await d.open(spec());
  await openRound(page, d, id);
  await d.patch(id, { set: { id: "db", title: "Which database for production?" } }, { reason: "Scope moved to production" });
  await expect(card(page, "db").locator(".q-state")).toBeVisible();
  await expect(card(page, "db").locator(".q-title")).toHaveText("Which database for production?", { timeout: 2000 });
});

test("new options and a new question appear, marked new, without a reload", async ({ page }) => {
  const id = await d.open(spec());
  await openRound(page, d, id);
  await d.patch(
    id,
    [
      { addOptions: { question: "db", options: [{ id: "duck", label: "DuckDB", then: "Embedded analytics." }] } },
      { add: { item: { id: "region", type: "single", title: "Which region?", why: "Latency.", options: [{ id: "eu", label: "EU", then: "Closer to users." }, { id: "us", label: "US", then: "Cheaper." }] }, after: "db" }, reason: "Latency came up" },
    ],
    { reason: "The agent found a lighter option" },
  );
  await expect(opt(page, "db", "duck")).toBeVisible({ timeout: 2000 });
  await expect(card(page, "region")).toHaveClass(/st-new/);
  await expect(card(page, "region").locator(".q-state")).toContainText("Latency came up");
});

test("focus and scroll position are the same before and after a patch", async ({ page }) => {
  const long = spec();
  long.questions.push(...filler(8));
  const id = await d.open(long);
  await openRound(page, d, id);
  const field = card(page, "f3").locator("textarea.answer-text");
  await field.scrollIntoViewIfNeeded();
  await field.click();
  await field.fill("half a thought");
  const before = await page.evaluate(() => ({ y: Math.round(scrollY), focus: document.activeElement?.className, text: document.activeElement?.value }));
  await d.patch(id, [{ ghost: "tabs" }, { set: { id: "db", title: "Which database, really?" } }], { reason: "Rethinking" });
  await expect(card(page, "tabs")).toHaveClass(/st-ghost/);
  const after = await page.evaluate(() => ({ y: Math.round(scrollY), focus: document.activeElement?.className, text: document.activeElement?.value }));
  expect(after.focus).toBe(before.focus);
  expect(after.text).toBe("half a thought");
  expect(Math.abs(after.y - before.y)).toBeLessThanOrEqual(2);
});

test("the question being typed in is not repainted and says it was updated", async ({ page }) => {
  const id = await d.open(spec());
  await openRound(page, d, id);
  const field = card(page, "name").locator("textarea.answer-text");
  await field.click();
  await field.fill("Atlas");
  await d.patch(id, { set: { id: "name", title: "What should it be named?" } }, { reason: "Wording only" });
  await expect(card(page, "name").locator(".q-state")).toContainText("Changed");
  // A second change while the user is still typing there is said in one line, not repainted.
  await d.patch(id, { set: { id: "name", title: "What do we name it?" } }, { reason: "Wording again" });
  await expect(card(page, "name").locator(".q-state")).toContainText("This question was updated");
  await expect(field).toBeFocused();
  await expect(field).toHaveValue("Atlas");
});

test("a rule in the spec ghosts a question the moment an answer changes, and undoes it", async ({ page }) => {
  const s = spec({ rules: [{ when: { question: "db", in: ["sqlite"] }, reason: "SQLite needs no admin pages", do: [{ ghost: ["tabs"] }] }] });
  const id = await d.open(s);
  await openRound(page, d, id);
  await opt(page, "db", "sqlite").click();
  await expect(card(page, "tabs")).toHaveClass(/st-ghost/);
  await expect(card(page, "tabs").locator(".q-state")).toContainText("SQLite needs no admin pages");
  await opt(page, "db", "pg").click();
  await expect(card(page, "tabs")).not.toHaveClass(/st-ghost/);
});

test("a question removed before the user saw it leaves the page and the count", async ({ page }) => {
  const s = spec();
  s.questions.push(...filler(20));
  const id = await d.open(s);
  await openRound(page, d, id);
  await expect(page.locator("#bar .bar-count")).toContainText("of 23");
  await d.patch(id, { remove: ["f19"] }, { reason: "Not needed after all" });
  await expect(card(page, "f19")).toHaveCount(0);
  await expect(page.locator("#bar .bar-count")).toContainText("of 22");
});

test("a rule ghosts a question and removes an option, and changing the answer undoes both", async ({ page }) => {
  const raw = JSON.parse(readFileSync(new URL("../examples/v3/reactive.questions.json", import.meta.url), "utf8"));
  const id = await d.open(raw);
  await openRound(page, d, id);
  await opt(page, "login", "link").click();
  await expect(card(page, "recover")).toHaveClass(/st-ghost/);
  await expect(opt(page, "store", "guest")).toHaveCount(0);
  await opt(page, "login", "password").click();
  await expect(card(page, "recover")).not.toHaveClass(/st-ghost/);
  await expect(opt(page, "store", "guest")).toHaveCount(1);
});

test("a ghost question no longer appears in the final answer check", async ({ page }) => {
  const id = await d.open(spec());
  await openRound(page, d, id);
  await d.patch(id, { ghost: "tabs" }, { reason: "Out of scope" });
  await expect(card(page, "tabs")).toHaveClass(/st-ghost/);
  await page.locator(".bar-done").click();
  await expect(page.locator(".rv-row")).toHaveCount(2, { timeout: 1200 });
  await page.locator("#overlay .btn.primary").click();
  await expect(page.locator(".done-view")).toBeVisible();
  expect((await d.round(id)).result.answers).not.toHaveProperty("tabs");
});

test("an added question keeps the selected answer through reload, Done and the journal", async ({ page }) => {
  const id = await d.open(spec(), { live: true });
  const question = {
    id: "region", title: "Which region?", why: "Latency.",
    options: [{ id: "eu", label: "Europe", recommended: true }, { id: "us", label: "America" }],
  };
  await d.patch(id, { add: { question, after: "name" } }, { reason: "New region available" });
  await openRound(page, d, id);
  await expect(card(page, "region")).toHaveClass(/st-new/);
  const saved = page.waitForResponse(r => r.url().endsWith(`/api/rounds/${id}/answer`));
  await opt(page, "region", "eu").click();
  expect((await saved).status()).toBe(200);
  await page.reload();
  await expect(opt(page, "region", "eu")).toHaveAttribute("aria-checked", "true");
  await page.locator(".bar-done").click();
  await expect(page.locator(".rv-row").filter({ hasText: question.title })).toContainText("Europe");
  await page.locator(".review .btn.primary").click();
  await expect(page.locator(".done-view")).toBeVisible();
  const { result } = await d.round(id);
  expect(result.answers.region).toEqual({ selected: ["eu"] });
  expect(result.digest).toContain("[region] Which region? → Europe");
  await page.reload();
  await expect(page.locator(".done-view")).toContainText(question.title);
  const { entries } = await d.must("GET", "/api/journal");
  expect(entries.find(e => e.round === id).questions).toContain(question.title);
});

const pickup = spec({
  questions: [
    ["method", "How do we hand over orders?", "pickup", "Pickup only", "Delivery"],
    ["area", "Where do we deliver?", "center", "City center", "Everywhere"],
    ["fee", "Delivery fee?", "flat", "Flat rate", "Free"],
  ].map(([id, title, pick, label, other]) => ({
    id, title, options: [{ id: pick, label, recommended: true }, { id: "other", label: other }],
  })),
  rules: [{ when: { question: "method", in: ["pickup"] }, do: [{ ghost: ["area", "fee"] }], reason: "Pickup only" }],
});

for (const offline of [false, true]) {
  test(`pickup recommendations omit delivery in review and ${offline ? "the download" : "the live result"}`, async ({ page }) => {
    const id = await d.open(pickup);
    if (offline) {
      const { file } = await d.must("POST", `/api/rounds/${id}/export`, { out: `${d.project}/pickup.decide.html` });
      await page.goto("file://" + file);
    } else await openRound(page, d, id);

    await page.locator(".bar-done").click();
    const rows = page.locator(".rv-row");
    await expect(rows).toHaveCount(1, { timeout: 1500 });
    await expect(rows).toContainText("Pickup only");
    await expect(page.locator("#rv-open")).toContainText("1 question");
    await page.locator('.rv-fill [value="skip"]').check();
    await expect(rows).toHaveCount(3);
    await expect(page.locator("#rv-open")).toContainText("3 questions");
    await page.locator('.rv-fill [value="recommend"]').check();
    await expect(rows).toHaveCount(1);
    const download = offline && page.waitForEvent("download");
    await page.locator(".review .btn.primary").click();
    await expect(page.locator(".sum-row")).toHaveCount(1);
    const result = offline ? JSON.parse(readFileSync(await (await download).path(), "utf8")) : (await d.round(id)).result;
    expect(result.answers).toEqual({ method: { selected: ["pickup"], flag: "delegate", auto: true } });
    expect(result.digest).not.toMatch(/\[(area|fee)\]/);
  });
}

test("a delivery answer takes priority over an automatic pickup recommendation", async ({ page }) => {
  const id = await d.open(pickup);
  await openRound(page, d, id);
  await page.locator(".bar-done").click();
  await page.locator(".review .btn.ghost").click();
  await opt(page, "area", "other").click();
  await page.locator(".bar-done").click();
  await expect(page.locator(".rv-fill")).toContainText("Let the agent decide");
  await expect(page.locator(".rv-a").first()).toContainText("agent decides");
  await expect(page.locator(".rv-a").nth(1)).toContainText("Everywhere");
  await page.locator(".review .btn.primary").click();
  await expect(page.locator(".sum-row")).toHaveCount(3);
  const { result } = await d.round(id);
  expect(result.answers.area).toEqual({ selected: ["other"] });
  expect(result.answers.method.selected).toEqual([]);
  expect(result.digest).not.toContain("Pickup only");
});

test("pickup review respects user and agent restores across a reload", async ({ page }) => {
  const id = await d.open(pickup);
  await d.patch(id, { ghost: "area" }, { reason: "Check scope" });
  await openRound(page, d, id);
  await card(page, "area").locator('[data-act="restore"]').click();
  await expect.poll(async () => (await d.round(id)).view.ghosts).toEqual([]);
  await d.patch(id, { restore: "fee" }, { override: true, reason: "Keep both delivery choices" });
  await page.reload();
  await page.locator(".bar-done").click();
  await expect(page.locator(".rv-row")).toHaveCount(3);
  await page.locator(".review .btn.primary").click();
  await expect(page.locator(".sum-row")).toHaveCount(3);
});

test("a delivery answer from a second tab requires a fresh pickup review", async ({ page, context }) => {
  const id = await d.open(pickup);
  await openRound(page, d, id);
  await page.locator(".bar-done").click();
  await expect(page.locator(".rv-row")).toHaveCount(1);
  const other = await context.newPage();
  await openRound(other, d, id);
  await opt(other, "fee", "other").click();
  await expect(opt(page, "fee", "other")).toHaveAttribute("aria-checked", "true");
  await page.locator(".review .btn.primary").click();
  await expect(page.locator(".rv-row")).toHaveCount(3, { timeout: 2000 });
  await expect(page.locator(".rv-a").last()).toContainText("Free");
  expect((await d.round(id)).status).toBe("pending");
  await page.locator(".review .btn.primary").click();
  await expect(page.locator(".sum-row")).toHaveCount(3);
  const { result } = await d.round(id);
  expect(result.answers.method.selected).toEqual([]);
  expect(result.answers.fee).toEqual({ selected: ["other"] });
});

test("a personal decision that opens during pickup review blocks submit", async ({ page }) => {
  const id = await d.open({
    ...pickup,
    questions: [...pickup.questions, {
      id: "permit", title: "Who signs the delivery permit?", type: "text", mine: true, showIf: { q: "method", in: ["other"] },
    }],
  });
  await openRound(page, d, id);
  await page.locator(".bar-done").click();
  await expect(page.locator(".rv-row")).toHaveCount(1);
  await d.answer(id, "method", { selected: ["other"] });
  await expect(card(page, "permit")).not.toHaveClass(/st-ghost/);
  await page.locator(".review .btn.primary").click();
  await expect(page.locator(".rv-warn.block")).toContainText("Who signs the delivery permit?", { timeout: 2000 });
  await expect(page.locator(".review .btn.primary")).toBeDisabled();
  expect((await d.round(id)).status).toBe("pending");
});
