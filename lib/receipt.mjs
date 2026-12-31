// A delivery receipt lives beside the round. The owner's answers and journal
// are immutable. Agent reports are separate, explicitly attributed statements.
import { readFileSync } from "node:fs";
import { join } from "node:path";

export function readReceipt(dir) {
  try {
    const value = JSON.parse(readFileSync(join(dir, "receipt.json"), "utf8"));
    if (typeof value?.receivedAt === "string") return value;
  } catch {}
  return null;
}

export function checkedReport(input, now) {
  const clean = (key, max) => {
    const value = input?.[key];
    if (typeof value !== "string" || !value.trim() || value.length > max || /[\u0000-\u001f\u007f]/.test(value))
      throw Object.assign(new Error("Give a short " + key + " on one line (up to " + max + " characters)."), { status: 422 });
    return value.trim();
  };
  return {
    text: clean("text", 500),
    ...(input.version != null && { version: clean("version", 120) }),
    ...(input.check != null && { check: clean("check", 300) }),
    at: new Date(now).toISOString(),
  };
}
