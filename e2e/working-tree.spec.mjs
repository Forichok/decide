import { test, expect } from "@playwright/test";
import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { startDecide, MOBILE } from "./helpers.mjs";
import { outline } from "../lib/review/outline.mjs";

test("changes and missing checks lead the review, the exact line opens, and adding a file invalidates the old checks", async ({ page }) => {
  const d = await startDecide({ name: "worktree" });
  try {
    const env = { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" };
    for (const key of ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE"]) delete env[key];
    const git = (...args) => execFileSync("git", ["-c","user.name=Review","-c","user.email=test@example.invalid",...args],{cwd:d.project,env});
    const write = (file, data) => writeFileSync(join(d.project,file),data);
    git("init","-q");
    write("limit.js","limit = 60\n");
    git("add","limit.js");
    git("commit","-qm","before");
    write("limit.js","limit = 80\n");
    write("other.txt","another task");
    const task = "Publishing";
    const choices = await d.open({ task, title:"Editor", questions:[
      {id:"limit",title:"Maximum length",type:"text"},{id:"draft",title:"Keep drafts",type:"text"},{id:"count",title:"Word count",type:"text"},
    ]});
    await d.must("POST","/api/rounds/"+choices+"/submit",{answers:{limit:{text:"80 words"},draft:{text:"all drafts"},count:{text:"a visible counter"}}});
    const { skeleton }=await outline({top:d.project,workingTree:{files:["limit.js"],mixed:["limit.js"]}});
    const version=skeleton.workingTree.version;
    const chapter={id:"publishing",title:"Publish",summary:"Change the limit",hunks:["limit.js"],focus:[{at:"limit.js:1",note:"Boundary when publishing"}]};
    const evidence={target:chapter.id,at:"limit.js:1",check:"npm test",version};
    const opened=await d.must("POST","/api/rounds",{project:d.project,mode:"review",open:false,spec:{
      title:"Editing notes",task,workingTree:skeleton.workingTree,chapters:[chapter],checks:[{command:"npm test",exit:0}],
      outcomes:[
        {...evidence,decision:choices+"/limit",status:"met",result:"80 words allowed"},
        {...evidence,decision:choices+"/draft",version:"0".repeat(64),status:"met",result:"Restored"},
        {...evidence,decision:choices+"/count",status:"changed",result:"Counter missing"},
      ]}});
    await page.goto(opened.url);
    const group=page.locator(".task-flow");
    await expect(group.locator(".tf-row").first()).toContainText("Counter missing");
    await expect(group.locator(".tf-row").nth(1)).toContainText("different version");
    await expect(group.locator(".tf-row").nth(1)).not.toContainText("exit 0");
    await expect(group.locator(".tf-more .tf-row")).toBeHidden();
    const limit = group.locator(".tf-row").filter({ hasText: "80 words allowed" });
    await expect(limit).toContainText("exit 0");
    await group.locator(".tf-row").first().getByRole("button").click();
    const place = page.locator("tr.cr-place").first();
    await expect(place).toBeFocused();
    write("limit.js","limit = 90\n");
    await expect(limit).toBeVisible();
    await expect(limit).toContainText("different version");
    await expect(limit).not.toContainText("exit 0");
    await expect(place).toBeFocused();
    write("limit.js","limit = 80\n");
    await expect(limit).toBeHidden();
    const scope = page.locator(".cr-scope");
    await expect(scope).toContainText("whole file");
    await page.setViewportSize(MOBILE);
    await scope.locator("summary").click();
    await scope.getByLabel("other.txt").check();
    await scope.getByRole("button", { name:/Add to review/ }).click();
    await expect(scope.locator(".cr-selected")).toContainText("other.txt");
    await expect(group.locator(".tf-more")).toHaveCount(0);
    await expect(scope).toContainText("Check the expanded version");
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  } finally { await d.stop(); }
});

test("a replaced decision blocks approval in an open review verdict and keeps the return note", async ({ page }, testInfo) => {
  const d = await startDecide({ name: "review-outdated" });
  try {
    const git = (...args) => execFileSync("git", ["-c", "user.name=Review", "-c", "user.email=test@example.invalid", "-c", "commit.gpgsign=false", ...args], { cwd: d.project });
    git("init", "-q");
    writeFileSync(join(d.project, "limit.js"), "export const limit = 60;\n");
    git("add", "limit.js");
    git("commit", "-qm", "before");
    writeFileSync(join(d.project, "limit.js"), "export const limit = 80;\n");
    const task = "Publishing limit";
    const choices = await d.open({ task, title: "Publishing", questions: [{ id: "limit", type: "text", title: "Maximum length" }] });
    await d.must("POST", `/api/rounds/${choices}/submit`, { answers: { limit: { text: "80 words" } } });
    const { skeleton } = await outline({ top: d.project, workingTree: { files: ["limit.js"], mixed: ["limit.js"] } });
    const decision = `${choices}/limit`;
    const opened = await d.must("POST", "/api/rounds", { project: d.project, mode: "review", open: false, spec: {
      title: "Change the publishing limit", task, workingTree: skeleton.workingTree,
      chapters: [{ id: "limit", title: "Limit", summary: "One constant", hunks: ["limit.js"], focus: [{ at: "limit.js:1", note: "Publication limit" }] }],
      checks: [{ command: "npm test", exit: 0 }],
      outcomes: [{ decision, target: "limit", at: "limit.js:1", check: "npm test", version: skeleton.workingTree.version, status: "met", result: "80 words allowed" }],
    } });
    const hunk = (await d.round(opened.id)).review.chapters[0].ids[0];
    await d.must("POST", `/api/rounds/${opened.id}/comment`, { hunk, kind: "nit", text: "Name the unit in the constant." });
    await page.setViewportSize(MOBILE);
    await page.goto(opened.url);
    const flow = page.locator(".task-flow");
    await flow.locator(".tf-more summary").click();
    await expect(flow.locator(".tf-result.met")).toContainText("80 words allowed");
    await page.locator(".cr-finish").click();
    const modal = page.locator(".cr-verdict");
    const approve = modal.locator('[data-verdict="approve"]');
    const nits = modal.locator('[data-verdict="nits"]');
    await approve.click();
    await expect(approve).toHaveAttribute("aria-pressed", "true");
    const note = modal.locator("textarea");
    await note.fill("Check the boundary at the new limit.");
    await note.press("Shift+Home");

    const revision = await d.must("POST", "/api/journal/revise", { project: d.project, decision });
    await d.must("POST", `/api/rounds/${revision.id}/submit`, { answers: { limit: { text: "100 words" } } });
    await expect(modal.getByText(/decision.*changed/i)).toContainText("return");
    await expect(approve).toBeDisabled();
    await expect(approve).toHaveAttribute("aria-pressed", "false");
    await expect(nits).toBeDisabled();
    await expect(modal.locator(".btn.primary")).toBeDisabled();
    await expect(flow.locator(".tf-result.met")).toHaveCount(0);
    await expect(note).toBeFocused();
    await expect(note).toHaveValue("Check the boundary at the new limit.");
    expect(await note.evaluate(el => [el.selectionStart, el.selectionEnd])).toEqual([0, 36]);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    await expect(page.locator("#toast.show")).toHaveCount(0);
    await page.screenshot({ path: testInfo.outputPath("review-outdated.png"), animations: "disabled" });
    await note.press("Control+Enter");
    await expect(modal).toBeVisible();
    expect((await d.round(opened.id)).status).toBe("pending");
    await modal.locator('[data-verdict="return"]').click();
    await modal.getByRole("button", { name: "Return to the agent" }).click();
    await expect(page.locator(".done-view")).toContainText("Check the boundary at the new limit.");
    const { result } = await d.round(opened.id);
    expect(result).toMatchObject({ verdict: "return", note: "Check the boundary at the new limit.", outdatedDecisions: [decision],
      comments: [expect.objectContaining({ text: "Name the unit in the constant." })] });
  } finally { await d.stop(); }
});
