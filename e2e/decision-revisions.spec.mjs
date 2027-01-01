import { test, expect } from "@playwright/test";
import { appendJournal } from "../lib/journal.mjs";
import { startDecide, MOBILE } from "./helpers.mjs";

test("the owner changes one answer from the journal, sees only declared dependents and retains history", async ({ page }) => {
  const d = await startDecide({ name: "decisions" });
  try {
    const id = await d.open({ title: "Publishing", task: "Field notes", questions: [
      { id: "limit", title: "Word limit", type: "text" },
      { id: "draft", title: "Save a draft", type: "text" },
      { id: "count", title: "Remaining words", type: "text", dependsOn: ["limit"] },
    ] });
    await d.must("POST", "/api/rounds/" + id + "/submit", { answers: {
      limit: { text: "60 words" }, draft: { text: "any length" }, count: { text: "show red on overflow" },
    } });
    await page.setViewportSize(MOBILE);
    await page.goto(d.origin + "/#journal");
    await page.locator(".jp-digest summary").click();
    await page.locator(".jp-record").filter({ hasText: "Word limit" }).getByRole("button", { name: /Change answer/ }).click();
    await expect(page.locator(".task-return")).toContainText("60 words");
    await expect(page.locator(".task-return")).toContainText("Remaining words");
    await expect(page.locator(".task-return")).not.toContainText("Save a draft");
    await expect(page.locator(".answer-text")).toHaveValue("");
    // The announcement of this very round must not cover the new answer.
    expect(await page.locator("#toast.show").count()).toBe(0);
    await page.locator(".answer-text").fill("80 words");
    await page.locator(".bar-done").click();
    await page.locator("#overlay .btn.primary").click();
    await expect(page.locator(".sum-a")).toContainText("80 words");
    await page.goto(d.origin + "/#journal");
    await expect(page.locator(".jp-digest")).toHaveCount(2);
    await page.locator(".jp-digest").last().locator("summary").click();
    const old = page.locator(".jp-digest").last().locator(".jp-record");
    await expect(old.first()).toContainText("60 words");
    await expect(old.first().getByRole("button")).toHaveCount(0);
    await expect(old.nth(1).getByRole("button")).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  } finally { await d.stop(); }
});

test("only the current decision offers to write an accepted ADR on the receipt", async ({ page }) => {
  const d = await startDecide({ name: "decision-record" });
  try {
    const task = "Publishing";
    const original = await d.open({ task, title: "Length", questions: [{ id: "limit", title: "Word limit", type: "text" }] });
    const answer = (id, value) => d.must("POST", "/api/rounds/" + id + "/submit", { answers: { limit: value } });
    const amend = () => d.must("POST", "/api/journal/revise", { project: d.project, decision: original + "/limit" });
    await answer(original, { text: "60" });
    const save = page.getByRole("button", { name: "Save as ADR" });
    await page.goto(d.url(original));
    await expect(save).toBeVisible();
    await page.locator(".sum-row").click();
    const skipped = await amend();
    await answer(skipped.id, { flag: "skip" });
    await expect(save).toBeVisible();
    const revision = await amend();
    await answer(revision.id, { text: "80" });
    await expect(save).toBeHidden({ timeout: 2400 });
    for (const id of [original, skipped.id, revision.id]) {
      await page.goto(d.url(id));
      await page.reload();
      await expect(page.locator(".done-view")).toBeVisible();
      await expect(save).toHaveCount(id === revision.id ? 1 : 0);
    }
  } finally { await d.stop(); }
});

test("a Russian journal and a later task show the owner's actual suggestions without transport details", async ({ page }) => {
  const d = await startDecide({ name: "decision-text" });
  try {
    const task = "Редактор заметок";
    const deck = await d.open({ title: "Заметки", goal: "Разрешить доступ", task, cards: [
      { id: "read", title: "Кто читает?", left: "Все", right: "Никто" },
    ] }, { mode: "swipe" });
    await d.must("POST", "/api/rounds/" + deck + "/swipe", { card: "read", side: "own", text: "Только редакторы" });
    await d.must("POST", "/api/rounds/" + deck + "/submit", {});
    const plan = await d.open({ title: "Публикация", task, questions: [
      { id: "p", type: "plan", title: "Длина", plan: { text: "60 слов" } },
    ] });
    const answer = { planAction: "revise", edits: [{ id: "e", start: 0, end: 2, quote: "60", replacement: "80", comment: "Нужен запас" }] };
    await d.must("POST", "/api/rounds/" + plan + "/submit", { answers: { p: answer } });
    await page.goto(d.origin + "/?lang=ru#journal");
    await expect(page.locator(".jp-digest")).toHaveCount(2);
    for (const summary of await page.locator(".jp-digest summary").all()) await summary.click();
    const check = async rows => {
      await expect(rows).toHaveCount(2);
      const text = (await rows.allInnerTexts()).join(" ");
      expect(text).toContain("Только редакторы");
      expect(text).toContain("60");
      expect(text).toContain("80");
      expect(text).toContain("Нужен запас");
      expect(text).not.toMatch(/their own answer|UTF-16|revise plan|replacement/);
    };
    await check(page.locator(".jp-record"));
    const next = await d.open({ title: "Продолжение", task, questions: [{ id: "author", title: "Автор", type: "text" }] });
    await page.goto(d.origin + "/?lang=ru#r=" + next);
    await page.locator(".tf-more summary").click();
    await check(page.locator(".tf-row"));
    expect((await d.round(plan)).result.answers.p).toEqual(answer);
  } finally { await d.stop(); }
});

test("journal outcomes keep their status, gap, check, version and actual exit on a phone", async ({page})=>{
  const d = await startDecide({name:"history-evidence"});
  try {
    const task = "Publishing";
    const original = await d.open({task, title:"Editor", questions:[{id:"limit",title:"Length",type:"text"}]});
    await d.must("POST","/api/rounds/" + original + "/submit",{answers:{limit:{text:"80"}}});
    const { dataDir } = await d.round(original);
    const head = "aaaaaaaaab" + "0".repeat(30);
    for (const [id,version,exit] of [["a-abcdef","oldversion",0],["b-abcdef",head,1],["c-abcdef",head,0]]) {
      const row = {decision:original+"/limit",status:"met",target:"limit",at:"src/limit.js:4",result:"Up to 80",check:"npm test",version};
      const review = {task, checks:[{command:"npm test",exit}],chapters:[{id:"limit",focus:[{at:row.at}]}],outcomes:[row]};
      appendJournal(dataDir,{mode:"review",spec:review},{submittedAt:new Date().toISOString(),title:id,round:id,verdict:"return",range:{head}});
    }
    await page.setViewportSize(MOBILE);
    await page.goto(d.origin+"/#journal");
    const result = id => page.locator(".jp-item").filter({hasText:id}).locator(".jp-record");
    await expect(result("a-abcdef")).toContainText("Still open",{timeout:2000});
    await expect(result("a-abcdef")).toContainText("different version");
    await expect(result("a-abcdef")).toContainText("oldversion");
    await expect(result("a-abcdef")).not.toContainText("exit 0");
    await expect(result("b-abcdef")).toContainText("exit 1");
    await expect(result("b-abcdef")).toContainText("check failed");
    await expect(result("c-abcdef")).toContainText("exit 0");
    await expect(result("c-abcdef")).toContainText("npm test");
    await expect(result("c-abcdef")).toContainText(head.slice(0,10));
    expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(MOBILE.width);
  } finally { await d.stop(); }
});

test("a question about an amended answer does not turn the new value into a provisional flag", async ({page})=>{
  const d = await startDecide({name:"revised-ask"});
  try {
    const task = "Amended limit";
    const q={id:"limit",title:"Word limit",type:"text"};
    const original = await d.open({task,title:"Original",questions:[q]});
    await d.must("POST","/api/rounds/"+original+"/submit",{answers:{limit:{text:"60"}}});
    const id = await d.open({task,title:"Correction",questions:[{...q,amends:original+"/limit"}]}, {live:true});
    await page.goto(d.url(id));
    await page.locator(".answer-text").fill("80");
    await page.locator(".q-explain").click();
    await page.locator(".ask-input").fill("Does this affect drafts?");
    await page.locator(".ask-input").press("Control+Enter");
    await expect(page.locator(".ask-input")).toHaveValue("");
    const ask=await d.next(id);
    expect(ask.kind).toBe("ask");
    await d.ack(id,ask.seq);
    await page.locator(".bar-done").click();
    await expect(page.locator(".rv-a")).toContainText("80");
    await page.locator("#overlay .btn.primary").click();
    await expect(page.locator(".sum-row")).toBeVisible();
    const final=await d.next(id);
    expect(final.payload.answers.limit).toEqual({text:"80"});
    await d.ack(id,final.seq);
    const later=await d.open({task,title:"Check",questions:[{...q,id:"later"}]});
    expect((await d.round(later)).flow.decisions.map(d=>d.value)).toEqual(["80"]);
  } finally { await d.stop(); }
});
