// Exercise a local plan review through wait, ack and report, including the
// agent's write to its own disposable plan.md.
import { test, expect } from "@playwright/test";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { createInterface } from "node:readline";

test("the guided example returns a missing rule to the file before approval", async ({ page }) => {
  const script = fileURLToPath(new URL("../scripts/demo-plan.mjs", import.meta.url));
  const child = spawn(process.execPath, [script, "--lang", "ru"], { stdio: ["ignore", "pipe", "pipe"] });
  const exit = once(child, "exit");
  const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
  let errors = "";
  child.stderr.setEncoding("utf8").on("data", data => { errors += data; });
  const read = async pattern => {
    for (;;) {
      const { done, value } = await lines.next();
      if (done) throw new Error(errors || "Demo stopped before " + pattern);
      const match = pattern.exec(value);
      if (match) return match[0];
    }
  };
  const open = async () => {
    await page.goto(await read(/http:\/\/127\.0\.0\.1:\d+\/\?lang=ru#r=[\da-z]+-[a-f\d]+/));
    await expect(page.locator(".plan")).toBeVisible();
  };
  const send = async () => {
    await page.locator(".plan-confirm").click();
    await page.locator(".bar-done").click();
    await page.locator("#overlay .btn.primary").click();
    await expect(page.locator(".receipt")).toBeVisible();
  };
  let file;
  try {
    file = await read(/\/.*\/plan\.md$/);
    await open();
    const before = readFileSync(file, "utf8");
    await page.getByRole("button", { name: "Найти фразу" }).click();
    await page.locator(".plan-find input").fill("60");
    await page.locator(".plan-fields textarea").first().fill("80");
    await page.locator(".plan-stage").click();
    expect(readFileSync(file, "utf8")).toBe(before);
    await send();
    await open();
    await expect(page.locator(".plan-loss")).toContainText("Сохранять черновик любой длины");
    expect(readFileSync(file, "utf8")).not.toContain("Сохранять черновик");
    await page.locator(".plan-restore").click();
    await send();
    await open();
    expect(readFileSync(file, "utf8")).toBe(before.replace("60", "80"));
    await expect(page.locator(".plan-loss")).toHaveCount(0);
    await expect(page.locator(".plan-reading")).toContainText("Сохранять черновик");
    await send();
    await expect(page.locator(".receipt")).toContainText("План согласован");
    expect(readFileSync(file, "utf8")).toBe(before.replace("60", "80"));
  } finally {
    child.kill("SIGTERM");
    const [code] = await exit;
    if (file) {
      expect(code, errors).toBe(0);
      expect(existsSync(file)).toBe(false);
    }
  }
});
