import { test, expect } from "@playwright/test";
import { readFileSync } from "node:fs";
import { startDecide } from "./helpers.mjs";
import { tabKey } from "./ui.mjs";

const example = JSON.parse(readFileSync(new URL("../examples/v3/plan-editor.questions.json", import.meta.url)));
const original = example.questions[0].plan.text;
const round = text => ({ questions: [{ id: "p", type: "plan", title: "Check uploads", plan: { text } }] });
const button = (page, name) => page.getByRole("button", { name, exact: true });
const select = async (page, start, end) => {
  const source = page.locator(".plan-source");
  if (!await source.isVisible()) await page.locator(".plan-mode-switch").click();
  await source.evaluate((el, [from, to]) => {
    el.focus();
    el.setSelectionRange(from, to);
  }, [start, end]);
};
let d;
test.beforeAll(async () => { d = await startDecide({ name: "plan-editor" }); });
test.afterAll(async () => d?.stop());

test("a first draft fills the page without an empty comparison column", async ({ page }) => {
  const id = await d.open(round("## Notes\n- Publish up to 60 words.\n- Save drafts."));
  await page.goto(d.url(id));
  const card = page.locator(".plan-mode .plan");
  await expect(card).toBeVisible();
  for (const width of [1440, 940, 939, 390]) {
    await page.setViewportSize({ width, height: 900 });
    const dimensions = await card.evaluate(el => {
      const area = el.getBoundingClientRect();
      const editor = el.querySelector(".plan-editor").getBoundingClientRect();
      return { left: editor.left - area.left, right: area.right - editor.right };
    });
    expect(dimensions.left, "left margin at " + width).toBeLessThanOrEqual(2);
    expect(dimensions.right, "right margin at " + width).toBeLessThanOrEqual(2);
  }
});

test("a keyboard edit at the second match keeps the original UTF-16 offsets through draft and submit", async ({ page, browserName }) => {
  const text = "📷 up to 5 MB\r\nAgain, up to 5 MB\r\n<img src=x onerror=alert(1)>";
  const id = await d.open(round(text));
  await page.goto(d.url(id));
  await button(page, "Find phrase").click();
  const search = page.getByRole("searchbox");
  await search.fill("5 MB");
  await search.press("Enter");
  await expect(page.locator(".plan-selection")).toContainText("Line 2");
  await expect(page.locator(".plan-selection")).toContainText("Again");
  await expect(page.locator(".plan-selection mark")).toHaveText("5 MB");
  const field = page.getByLabel("Replacement", { exact: true });
  await field.fill("10 MB");
  await expect.poll(async () => (await d.answers(id)).p?.planDraft?.entry?.replacement).toBe("10 MB");
  await page.reload();
  await expect(field).toHaveValue("10 MB");
  await button(page, "Add suggestion").click();
  await expect(page.locator(".plan-edits li")).toHaveCount(1);
  await expect.poll(async () => (await d.answers(id)).p?.planDraft?.edits.length).toBe(1);
  expect((await d.answers(id)).p.planAction).toBeNull();
  await page.reload();
  const source = page.locator(".plan-source");
  await source.focus();
  await source.press("Control+Home");
  await source.press("Shift+ArrowRight");
  await expect(page.locator(".plan-selection mark")).toHaveText("📷");
  await source.press(tabKey(browserName));
  await expect(field).toBeFocused();
  await page.getByLabel("Comment", { exact: true }).fill("Keep <b>camera</b>");
  await button(page, "Add suggestion").click();
  await expect(page.locator(".plan-edits li")).toHaveCount(2);
  await expect(page.locator(".plan img, .plan-edits b")).toHaveCount(0);
  await page.locator(".plan-edits li").filter({ hasText: "camera" }).getByRole("button", { name: /Remove/ }).click();
  await select(page, 25, 30);
  await expect(page.locator(".plan-selection")).toContainText(/overlap/);
  await button(page, "Cancel").click();
  await button(page, "Confirm suggestions").click();
  await button(page, "Change decision").click();
  await expect(page.locator(".plan-edits li")).toHaveCount(1);
  await button(page, "Confirm suggestions").click();
  await page.locator(".bar-done").click();
  await expect(page.locator(".rv-a")).toContainText("10 MB");
  await page.locator("#overlay .btn.primary").click();
  await expect(page.locator(".sum-a")).toContainText("10 MB");
  const result = (await d.round(id)).result.answers.p;
  const start = text.lastIndexOf("5 MB");
  expect(result).toEqual({ planAction: "revise", edits: [{ id: expect.any(String), start, end: start + 4, quote: "5 MB", replacement: "10 MB" }] });
  const item = await d.next(id);
  expect(item.kind).toBe("final");
  expect(item.payload.answers.p).toEqual(result);
  expect(item.payload.digest).toContain(JSON.stringify(result.edits[0]));
  await d.ack(id, item.seq);
});

test("a comment on a multiline range at the end of a 64000-character plan stays on that range", async ({ page }) => {
  const quote = "📷 Keep\r\nthe draft";
  const pad = 64000 - quote.length;
  const text = "## Uploads\r\n".repeat(6000).slice(0, pad - 2) + "\r\n" + quote;
  const id = await d.open(round(text));
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(d.url(id));
  const source = page.locator(".plan-source");
  const n = (await source.inputValue()).length;
  expect(await source.evaluate(el => el.scrollHeight > el.clientHeight)).toBe(true);
  await select(page, n - quote.replace("\r\n", "\n").length, n);
  await page.getByLabel("Comment", { exact: true }).fill("Even on retry");
  await select(page, 0, 3);
  await expect(page.locator(".plan-composer")).toContainText("Finish or cancel");
  await button(page, "Add suggestion").click();
  await button(page, "Confirm suggestions").click();
  await expect.poll(async () => (await d.answers(id)).p?.edits?.[0]).toEqual({
    id: expect.any(String), quote, start: pad, end: 64000, comment: "Even on retry",
  });
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
});

test("Russian phone layout has an editable prediction and explicit deletion", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.emulateMedia({ colorScheme: "dark" });
  const id = await d.open(example);
  await page.goto(d.url(id).replace("/#", "/?lang=ru#"));
  const model = page.locator(".plan-example");
  await expect(model).toContainText("Прогноз");
  await expect(model).toContainText("сможет");
  await model.getByRole("spinbutton").fill("11");
  await expect(model).toContainText("уменьшить");
  expect((await d.answers(id)).upload).toBeUndefined();
  const start = original.lastIndexOf("10 МБ");
  await select(page, start, start + 5);
  await expect(page.locator(".plan-selection mark")).toHaveText("10 МБ");
  await page.getByLabel("Удалить фрагмент").check();
  await button(page, "Добавить правку").click();
  await expect(page.locator(".plan-edits li")).toContainText("Удалить");
  await button(page, "Подтвердить правки").click();
  await expect.poll(async () => (await d.answers(id)).upload?.edits?.[0]?.replacement).toBe("");
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  await button(page, "Изменить решение").click();
  await page.locator(".plan-edits li button").click();
  await button(page, "Утвердить план").click();
  await expect.poll(async () => (await d.answers(id)).upload?.planAction).toBe("approve");
});

test("the owner tries the next value, edits the linked limit and undoes it without sending an answer", async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 812 });
  const input = structuredClone(example);
  input.questions[0].plan.example.anchor = "Ссылка для гостей\n- Принимать фото до 10 МБ";
  const id = await d.open(input);
  await page.goto(d.origin + "/?lang=ru#r=" + id);
  const model = page.locator(".plan-example");
  await model.getByRole("button", { name: /11 МБ/ }).click();
  await expect(model.locator("output")).toContainText("уменьшить");
  await model.getByRole("button", { name: "Изменить лимит" }).click();
  await expect(page.locator(".plan-selection")).toContainText("Ссылка для гостей");
  await expect(page.locator(".plan-selection mark")).toHaveText("10");
  const replacement = page.locator(".plan-fields textarea").first();
  await expect(replacement).toBeFocused();
  await replacement.fill("20");
  await expect(model.locator("output")).toContainText("сможет");
  await expect(model).toContainText(/10.*20/);
  await page.locator(".plan-stage").click();
  await expect(model.getByRole("spinbutton")).toHaveValue("11");
  await expect(model.locator("output")).toContainText("сможет");
  await page.locator(".plan-edits button").click();
  await expect(model.locator("output")).toContainText("уменьшить");
  expect((await d.round(id)).status).toBe("pending");
});

test("follow-up shows an unrequested loss, old context and the agent's claim for each suggestion", async ({ page }) => {
  const task = "Upload size";
  const text = "## Guests\n- Up to 5 MB.\n- Keep the draft.\n## Owners\n- Up to 5 MB.";
  const edit = (id, start, quote, fields) => ({ id, start, end: start + quote.length, quote, ...fields });
  const previous = await d.open({ ...round(text), task });
  const edits = [
    edit("a", text.lastIndexOf("5 MB"), "5 MB", { replacement: "10 MB" }),
    edit("b", text.indexOf("Keep"), "Keep the draft.", { comment: "During retries too" }),
    edit("c", 3, "Guests", { comment: "Also invited editors?" }),
    edit("d", text.indexOf("Owners"), "Owners", { comment: "Which users?" }),
  ];
  await d.must("POST", `/api/rounds/${previous}/submit`, {
    answers: { p: { planAction: "revise", edits } },
  });
  const next = round("## Guests\n- Up to 5 MB.\n## Owners\n- Up to 5 MB.");
  Object.assign(next.questions[0].plan, { previous, replies: [
    { id: "a", status: "addressed", detail: "Raised the limit" },
    { id: "b", status: "deferred", detail: "Awaiting design" },
    { id: "c", status: "open", detail: "Need access rules" },
  ] });
  const id = await d.open({ ...next, task });
  expect((await d.round(id)).spec.questions[0].plan.base).toEqual({
    round: previous, text, edits,
  });
  await page.goto(d.url(id));
  await expect(page.locator(".plan-diff .plan-del")).toContainText("Keep the draft.");
  const rows = page.locator(".plan-replies li");
  await expect(rows).toHaveCount(4);
  await expect(rows.nth(0)).toContainText("Raised the limit");
  await expect(rows.nth(0)).toContainText("Owners");
  await expect(rows.nth(0)).toContainText("Open");
  await expect(rows.nth(1)).toContainText("Awaiting design");
  await expect(rows.nth(1)).toContainText("During retries too");
  await expect(rows.nth(2)).toContainText("Need access rules");
  await expect(rows.nth(3)).toContainText("No reply");
  await expect(page.locator(".plan-example")).toHaveCount(0);
});

test("a lost condition is visible first and can be requested back from a phone without typing", async ({ page }) => {
  const task = "Редактор заметок";
  const text = "## Публикация\n- До 60 слов.\n- Сохранять черновик любой длины.\n- Показывать счётчик.";
  const before = await d.open({ ...round(text), title: "First draft for note editor", task });
  const start = text.indexOf("60");
  const edit = { id:"x", start, end:start + 2, quote:"60", replacement:"80" };
  await d.must("POST", "/api/rounds/" + before + "/submit", { answers: { p: { planAction:"revise", edits:[edit] } } });
  const updated = text.replace("60", "80").replace("- Сохранять черновик любой длины.\n", "");
  const input = round(updated);
  input.questions[0].title = "Когда можно опубликовать заметку?";
  Object.assign(input.questions[0].plan, {previous:before, replies:[{ id:"x", status:"addressed", detail:"До 80 слов" }]});
  const id = await d.open({ ...input, task, lang:"ru", title:"Публикация заметки" });
  await page.setViewportSize({ width:375, height:812 });
  await page.goto(d.origin + "/?lang=ru#r=" + id);
  const lost = page.locator(".plan-loss");
  await expect(lost).toContainText("Сохранять черновик любой длины", { timeout:2000 });
  await expect(lost).toBeInViewport({ratio:1});
  await expect(page.locator(".plan-remarks summary")).toContainText("Замена есть в тексте");
  await expect(page.locator(".plan-confirm")).toContainText("Утвердить без строки");
  await expect(page.locator(".plan-change del")).toContainText("60");
  await expect(page.locator(".plan-change ins")).toContainText("80");
  await button(page, "Попросить вернуть").click();
  await expect(page.locator(".plan-edits li")).toContainText("Сохранять черновик");
  await expect.poll(async () => (await d.answers(id)).p?.planDraft?.edits?.length).toBe(1);
  await page.reload();
  await page.locator(".bar-done").click();
  await expect(page.locator("#overlay .review")).toHaveCount(0);
  await expect(button(page, "Подтвердить правки")).toBeFocused();
  await button(page, "Подтвердить правки").click();
  await page.locator(".bar-done").click();
  await expect(page.locator(".rv-a")).toContainText("Сохранять черновик");
  await expect(page.locator(".rv-a")).not.toContainText("Показывать счётчик");
  await page.locator("#overlay .btn.primary").click();
  await expect(page.locator(".sum-row")).toBeVisible();
  await expect(page.locator(".sum-row .rule-row")).toHaveCount(0);
  await expect(page.locator(".history")).not.toContainText("First draft for note editor");
  const result = (await d.round(id)).result.answers.p;
  expect(result.planAction).toBe("revise");
  expect(result.edits).toHaveLength(1);
  const e = result.edits[0];
  expect(updated.slice(0,e.start)+e.replacement+updated.slice(e.end)).toBe(text.replace("60", "80"));
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375);
});

test("search previews the exact section immediately beside the input on mobile", async ({ page }) => {
  await page.setViewportSize({width:375,height:812});
  const id = await d.open(example);
  await page.goto(d.origin + "/?lang=ru#r=" + id);
  await button(page, "Найти фразу").click();
  const search = page.getByRole("searchbox");
  await search.fill("10 МБ");
  await search.press("Enter");
  await expect(page.locator(".plan-selection")).toContainText("Личный кабинет");
  const input = await search.boundingBox();
  const quote = await page.locator(".plan-selection").boundingBox();
  expect(Math.abs(quote.y - input.y)).toBeLessThan(150);
  await page.getByLabel("Замена", {exact:true}).fill("20 МБ");
  await page.locator(".bar-done").click();
  await expect(page.locator("#overlay .review")).toHaveCount(0);
  await expect(button(page, "Добавить правку")).toBeFocused();
  await button(page, "Добавить правку").click();
  await button(page, "Подтвердить правки").click();
  await page.locator(".bar-done").click();
  await expect(page.locator(".rv-a")).toContainText("Личный кабинет");
});

test("selecting a phrase in formatted Markdown retains the correct raw range, even after a CRLF", async ({ page }) => {
  const text = "## Guests\r\n- Up to **10 MB**.\r\n## Members\r\n- Up to **10 MB**.\r\n- <b>safe</b>";
  const id = await d.open(round(text));
  await page.goto(d.url(id));
  const article = page.locator(".plan-reading");
  await expect(article).toBeVisible({timeout:1800});
  await expect(article.locator("strong")).toHaveCount(2);
  await expect(article.locator("b")).toHaveCount(0);
  expect(await article.textContent()).toBe(text.replaceAll("\r\n","\n"));
  await article.locator("strong").last().evaluate(node => {
    const selection = document.getSelection();
    const range = document.createRange();
    range.selectNodeContents(node);
    selection.removeAllRanges();
    selection.addRange(range);
  });
  const selected = page.locator(".plan-selection");
  await expect(selected.locator("mark")).toHaveText("10 MB");
  await expect(selected).toContainText("Members");
  await page.getByLabel("Replacement", {exact:true}).fill("15 MB");
  await button(page,"Add suggestion").click();
  await button(page,"Confirm suggestions").click();
  await expect.poll(async () => (await d.answers(id)).p?.edits[0].start).toBe(text.lastIndexOf("10 MB"));
  await expect(page.locator(".plan-edits")).toContainText("Members");
});

test("Markdown can be inspected with the keyboard and selection always has a visible action", async ({ page }) => {
  const id = await d.open(round("## Drafts\n- Keep every draft."));
  await page.goto(d.url(id));
  const article = page.locator(".plan-reading");
  await expect(article).toBeVisible({timeout:1800});
  await article.focus();
  await article.press("Shift+ArrowRight");
  await expect(page.locator(".plan-source")).toBeFocused();
  await expect(page.locator(".plan-selection mark")).toHaveText("#");
  await button(page, "Cancel").click();
  await button(page, "Reading view").click();
  await expect(article).toBeVisible();
  await expect(page.locator(".plan-composer")).toBeHidden();
});

test("a replacement crossing bold text keeps the surrounding Markdown balanced", async ({ page }) => {
  const text = "## Notes\r\n- **Keep** every draft.\r\n- Use `UTF-8` only.";
  const id = await d.open(round(text));
  await page.goto(d.url(id));
  const selectSpan = async (selector, startsInside) => {
    await page.locator(".plan-reading " + selector).evaluate((element, from) => {
      const first = from ? element.firstChild : element.previousSibling.previousSibling;
      const last = from ? element.nextSibling.nextSibling : element.firstChild;
      document.getSelection().setBaseAndExtent(first, 0, last, last.length);
    }, startsInside);
  };
  await selectSpan("strong", true);
  await expect(page.locator(".plan-selection mark")).toHaveText("**Keep** every draft.");
  await page.getByLabel("Replacement", {exact:true}).fill("Save drafts.");
  await page.locator(".plan-stage").click();
  await selectSpan("code", false);
  await expect(page.locator(".plan-selection mark")).toHaveText("Use `UTF-8`");
  await page.getByLabel("Replacement", {exact:true}).fill("Use UTF-16");
  await page.locator(".plan-stage").click();
  await page.locator(".plan-confirm").click();
  await expect.poll(async () => (await d.answers(id)).p?.edits?.length).toBe(2);
  const updated = (await d.answers(id)).p.edits.reverse().reduce((s,e) =>
    s.slice(0,e.start) + e.replacement + s.slice(e.end), text);
  expect(updated).toBe("## Notes\r\n- Save drafts.\r\n- Use UTF-16 only.");
});

test("changing the units in the same rule makes the original forecast explicit", async ({ page }) => {
  const id = await d.open(example);
  await page.goto(d.origin + "/?lang=ru#r=" + id);
  const pos = original.indexOf("МБ");
  await select(page, pos, pos + 2);
  await page.locator(".plan-fields textarea").first().fill("ГБ");
  await expect(page.locator(".plan-example")).toContainText("исходному правилу");
  await page.locator(".plan-stage").click();
  await expect(page.locator(".plan-example")).toContainText("исходному правилу");
  await page.locator(".plan-edits button").click();
  await expect(page.locator(".plan-example")).not.toContainText("исходному правилу");
});

test("revision requests stay out of accepted records and linked rounds have no export button", async ({ page }) => {
  const task = "Private source";
  const first = await d.open({ ...round("## Publish\n- Limit 60."), task });
  await page.goto(d.url(first));
  await expect(button(page, "Export this round")).toHaveCount(1);
  await select(page, 19, 21);
  await page.locator(".plan-fields textarea").first().fill("80");
  await page.locator(".plan-stage").click();
  await page.locator(".plan-confirm").click();
  await page.locator(".bar-done").click();
  await page.locator("#overlay .btn.primary").click();
  await expect(page.locator(".sum-row")).toBeVisible();
  const prior = (await d.round(first)).result.answers.p;
  expect(prior.planAction).toBe("revise");
  await expect(button(page, "Save as ADR")).toHaveCount(0, {timeout:1600});
  expect((await d.call("POST", "/api/rounds/" + first + "/adr", {})).status).toBe(409);
  const next = round("## Publish\n- Limit 80.");
  next.questions[0].plan.previous = first;
  const id = await d.open({ ...next, task });
  await page.goto(d.url(id));
  await expect(page.locator(".plan-review")).toBeVisible();
  await expect(button(page, "Export this round")).toHaveCount(0);
});

test("approving a missing condition is secondary and quotes it again before sending", async ({ page }) => {
  const task = "Photo approval";
  const first = await d.open({ ...round("## Guest\n- Limit 60.\n- Save drafts.\n- Keep counter."), task });
  await d.must("POST", "/api/rounds/" + first + "/submit", { answers: { p: { planAction:"approve", edits:[] } } });
  const next = round("## Guest\n- Limit 80.\n- Keep counter.");
  next.questions[0].plan.previous = first;
  const id = await d.open({ ...next, task });
  await page.setViewportSize({width: 390, height:844});
  await page.goto(d.url(id));
  await page.locator(".bar-done").click();
  await expect(page.locator(".plan-restore")).toBeFocused({timeout:1500});
  await expect(page.locator(".plan-confirm")).not.toHaveClass(/primary/);
  const old = await page.locator(".plan-change del").boundingBox();
  const updated = await page.locator(".plan-change ins").boundingBox();
  expect(Math.abs(old.y - updated.y)).toBeLessThan(3);
  await page.locator(".plan-confirm").click();
  await page.locator(".bar-done").click();
  await expect(page.locator(".rv-a")).toContainText("Save drafts.");
  await expect(page.locator(".rv-a")).not.toContainText("Keep counter");
  expect((await d.round(id)).status).toBe("pending");
});

test("a partial styled word and the next word can be adjusted in source view", async ({ page }) => {
  const id = await d.open(round("## Drafts\n- **Preserve** drafts."));
  await page.goto(d.url(id));
  await page.locator(".plan-reading strong").evaluate(el => {
    document.getSelection().setBaseAndExtent(el.firstChild, 3, el.nextSibling.nextSibling, 7);
  });
  await expect(page.locator(".plan-selection")).toContainText("formatting");
  await expect(page.locator(".plan-fields")).toBeHidden();
  await page.locator(".plan-selection button").click();
  await expect(page.locator(".plan-source")).toBeFocused();
  await expect(page.locator(".plan-fields")).toBeVisible();
  await button(page,"Cancel").click();
  await expect(page.locator(".plan-composer")).toBeHidden();
});

for (const state of ["typed", "staged", "confirmed", "approved"]) {
  test("asking the agent preserves a " + state + " plan until a fresh decision", async ({page}) => {
    const id = await d.open({ ...round("## Posts\n- Up to 60 words."), task:"Question about " + state }, {live:true});
    await page.goto(d.url(id));
    const replacement = page.locator(".plan-fields textarea").first();
    if (state !== "approved") {
      await button(page,"Find phrase").click();
      await page.getByRole("searchbox").fill("60");
      await replacement.fill("80");
      if (state !== "typed") await page.locator(".plan-stage").click();
    }
    if (state === "confirmed" || state === "approved") await page.locator(".plan-confirm").click();
    await page.locator(".q-explain").click();
    await page.locator(".ask-input").fill("What happens to drafts?");
    await page.locator(".ask-input").press("Control+Enter");
    await expect(page.locator(".ask-input")).toHaveValue("");
    const question = await d.next(id);
    expect(question.kind).toBe("ask");
    await d.ack(id, question.seq);
    await page.locator(".bar-done").click();
    await expect(page.locator("#overlay .review")).toHaveCount(0);
    if (state === "typed") {
      await expect(replacement).toHaveValue("80");
      await page.locator(".plan-stage").click();
    }
    await expect(page.locator(".plan-confirm")).toBeFocused();
    if (state !== "approved") {
      await expect(page.locator(".plan-edits ins")).toHaveText("80");
      await expect.poll(async () => (await d.answers(id)).p?.planDraft?.edits[0].replacement).toBe("80");
    }
    await page.reload();
    await expect(page.locator(".plan-confirm")).toBeVisible();
    if (state !== "approved") await expect(page.locator(".plan-edits ins")).toHaveText("80");
    if (state === "confirmed") {
      await d.explain(id,"p","Drafts stay unlimited.",{askId:question.payload.ask.id});
      await expect(page.locator(".msg.agent")).toContainText("unlimited");
    }
    await page.locator(".plan-confirm").click();
    await page.locator(".bar-done").click();
    await page.locator("#overlay .btn.primary").click();
    await expect(page.locator(".sum-row")).toBeVisible();
    const final = await d.next(id);
    expect(final.kind).toBe("final");
    expect(final.payload.answers.p.flag).toBeUndefined();
    expect(final.payload.answers.p.planAction).toBe(state === "approved" ? "approve" : "revise");
    if (state !== "approved") expect(final.payload.answers.p.edits[0].replacement).toBe("80");
    await d.ack(id, final.seq);
  });
}
