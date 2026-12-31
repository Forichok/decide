import assert from "node:assert/strict";
import test from "node:test";
import { normalizeSpec } from "../lib/spec.mjs";
import { checkAnswers } from "../lib/answers.mjs";
import { digest, emptyAnswer, finalizeAnswers, isAnswered } from "../ui/js/logic.js";
import { TYPES } from "../ui/js/types/index.js";
import { evidence } from "../ui/js/types/plan-review.js";

const text = "  # 📷\r\n- up to 5 MB\r\n- up to 5 MB\r\n";
const example = { label: "Upload", unit: "MB", limit: 5, allowed: "Send", above: "Keep draft" };
const reply = { id: "p1", status: "addressed", detail: "Raised the limit" };
const previous = "1-abcdef";
const normalize = plan => normalizeSpec({ questions: [{ id: "upload", title: "Check uploads", type: "plan", plan }] });
const { spec } = normalize({ text });
const q = spec.questions[0];
const plan = TYPES.get("plan");
const start = text.lastIndexOf("5 MB");
const edit = { id: "p1", start, end: start + 4, quote: "5 MB", replacement: "10 MB", comment: "Second only" };
const revise = (...edits) => ({ planAction: "revise", edits });
const approve = { planAction: "approve", edits: [] };

test("plan is a native question. Markdown, CRLF and leading spaces survive normalization", () => {
  const input = { text, example, previous, replies: [reply] };
  const { spec, issues } = normalize(input);
  assert.deepEqual(issues, []);
  assert.deepEqual(spec.questions[0].plan, input);
  assert.equal(q.mine, true);
  assert.equal(normalize({ text: "x".repeat(64000) }).issues.length, 0);
});

test("public specs reject invalid references, ambiguous replies, executable examples and a supplied base", () => {
  for (const bad of [null, {}, { text: "  " }, { text: 0 }, { text: "x".repeat(64001) },
    { text, base: { text, edits: [], round: previous } }, { text, previous: "../attack" },
    { text, replies: [reply] }, { text, previous, replies: [null] }, { text, previous, replies: [reply, reply] },
    { text, previous, replies: [{ ...reply, status: "verified" }] }, { text, previous, replies: [{ ...reply, detail: " " }] },
    { text, example: null }, { text, example: { ...example, limit: 5.2 } }, { text, example: { ...example, formula: "alert(1)" } },
  ]) assert.ok(normalize(bad).issues.some(i => i.level === "error"), JSON.stringify(bad)?.slice(0, 100));
});

test("only owner confirmation leaves the draft. No implicit approval on skip or auto-fill", () => {
  const draft = { ...emptyAnswer(q), planDraft: { edits: [edit] } };
  const answer = (fields, fill) => finalizeAnswers(spec, { upload: { ...draft, ...fields } }, { fill }).upload;
  assert.equal(isAnswered(q, draft), false);
  assert.deepEqual(answer({}, "recommend"), { flag: "skip", auto: true });
  assert.deepEqual(answer({ ...revise(edit), planDraft: null }), revise(edit));
  assert.deepEqual(answer({ ...approve, planDraft: null }), approve);
  assert.deepEqual(answer({ ...approve, flag: "skip", planDraft: null }), { flag: "skip" });
});

test("imports check every UTF-16 range and keep an explicit deletion distinct from a comment", () => {
  const { replacement, ...comment } = edit;
  const deletion = { ...edit, replacement: "" };
  const read = raw => checkAnswers(spec, { answers: { upload: raw } });
  const neighbor = { id: "p2", start: edit.end, end: edit.end + 2, quote: "\r\n", replacement: "" };
  for (const raw of [approve, revise(deletion), revise(comment), revise(edit, neighbor), revise(edit)]) {
    assert.equal(plan.validPlanAnswer(q, raw), true);
    assert.deepEqual(read(raw).answers.upload, raw);
  }
  const emoji = text.indexOf("📷");
  const invalid = [revise(), { planAction: "approve", edits: [edit] }, { planAction: "approve" },
    { edits: [edit] }, { ...approve, auto: true }, { ...approve, flag: "skip" }, revise(null),
    revise(edit, { ...edit, id: "p2" }), revise(edit, { ...neighbor, id: edit.id }),
    ...[{ id: "" }, { quote: "5 mb" }, { start: -1 }, { start: start + 0.1 }, { end: 1000 },
      { start: emoji, end: emoji + 1, quote: text[emoji] }, { quote: "", end: start },
      { comment: 2 }, { replacement: null }, { unexpected: "ok" }].map(p => revise({ ...edit, ...p })),
    revise({ ...comment, comment: " " })];
  for (const raw of invalid) {
    assert.equal(plan.validPlanAnswer(q, raw), false, JSON.stringify(raw));
    assert.ok(read(raw).warnings.length, JSON.stringify(raw));
    assert.equal(read(raw).answers.upload.planAction, undefined);
  }
});

test("digest gives the agent exact edit IDs, positions, quoted text and intent", () => {
  const summary = digest(spec, { answers: { upload: revise({ ...edit, replacement: "" }) } });
  for (const part of ["revise", "p1", String(start), String(edit.end), "5 MB", "Second only", "delete"]) assert.ok(summary.includes(part), summary);
});

test("the expected replacement under another heading is not evidence that the requested passage changed", () => {
  const before = "## Guests\nLimit 5 MB\n## Owners\nLimit 9 MB";
  const start = before.indexOf("5 MB");
  const e = { id: "limit", start, end: start + 4, quote: "5 MB", replacement: "10 MB" };
  assert.equal(evidence(before, before.replace("5 MB", "10 MB"), e), "matches");
  assert.notEqual(evidence(before, "## Guests\nAsk first\n## Owners\nLimit 10 MB", e), "matches");
  assert.equal(evidence(before, before, e), "unchanged");
  assert.equal(evidence(before, before.replace("5 MB", "9 MB"), e), "missing");
  assert.equal(evidence(before, before.replace("9 MB", "5 MB"), e), "repeated");
});

test("a match in the same section remains visible when an unrelated adjacent condition disappears", async () => {
  const { missingLines } = await import("../ui/js/types/plan-changes.js");
  for (const before of [
    "## Publish\n- Allow 60 words.\n- Keep draft.\n- Show a counter.",
    "## Publish\n- Keep draft.\n- Allow 60 words.\n- Show a counter.",
  ]) {
    const start = before.indexOf("60");
    const e = { id: "size", start, end: start + 2, quote: "60", replacement: "80" };
    const after = "## Publish\n- Allow 80 words.\n- Show a counter.";
    assert.equal(evidence(before, after, e), "matches");
    const missing = missingLines({ text: before, edits: [e] }, after);
    assert.deepEqual(missing.map(item => item.line), ["- Keep draft."]);
    const fix = missing[0].restore;
    assert.equal(after.slice(0, fix.start) + fix.replacement + after.slice(fix.end), before.replace("60", "80"));
    assert.notEqual(evidence(before, after.replace("Publish", "Private"), e), "matches");
  }
});

test("a question about a line and a request to change one word never authorize silent removal", async () => {
  const { missingLines } = await import("../ui/js/types/plan-changes.js");
  const text = "## Limit\n- Keep drafts.\n- Publish.";
  for (const e of [{ comment:"Do we need this?" }, { replacement:"Save" }, { replacement:"" }]) {
    const edits = [{ id:"draft", start:11, end:15, quote:"Keep", ...e }];
    assert.deepEqual(missingLines({ text, edits }, "## Limit\n- Publish.").map(r => r.line), ["- Keep drafts."]);
  }
});

test("the prediction changes only when the owner edits the bound number, including a repeated limit", async () => {
  const { limitRange, proposedLimit } = await import("../ui/js/types/plan-changes.js");
  const source = "Guests: 60 words.\r\nOwners: 60 words.";
  const rule = { ...example, limit: 60, anchor: "Guests: 60 words" };
  const draft = edit => ({ ...edit, end: edit.start + edit.quote.length });
  const a = draft({ start: source.indexOf("60"), quote: "60", replacement: "80" });
  const b = draft({ ...a, start: source.lastIndexOf("60") });
  const range = limitRange(source, rule);
  assert.deepEqual(range, { start: a.start, end: a.end, quote: "60" });
  assert.equal(proposedLimit(range, [a]), 80);
  assert.equal(proposedLimit(range, [b]), 60);
  assert.equal(proposedLimit(range, [draft({ ...a, quote: "60 words", replacement: "80 words" })]), 80);
  assert.equal(proposedLimit(range, [draft({ ...a, quote: "60 words", replacement: "80 MB" })]), null);
  assert.equal(proposedLimit(range, [{ ...a, replacement: "" }]), null);
  assert.equal(proposedLimit(range, [{ ...a, replacement: "unlimited" }]), null);
  for (const [text, anchor] of [[source, "60 words"], ["160 words", "60 words"], ["60.5", "60"], ["60 and 60", "60 and 60"], [source, "Missing"]]) {
    assert.ok(normalize({ text, example: { ...rule, anchor } }).issues.some(i => i.level === "error"), anchor);
  }
  assert.deepEqual(normalize({ text: source, example: rule }).spec.questions[0].plan.example, rule);
});

test("a human edit names its section even with code and repeated limits", async () => {
  const { planHeading, editText } = await import("../ui/js/record-text.js");
  const source = "## Гости\n10 МБ\n## Личный кабинет\n~~~md\n# пример\n~~~\nдо 10 МБ";
  const heading = planHeading(source, source.lastIndexOf("10 МБ"));
  assert.equal(planHeading("## C#\nTitle", 6), "C#");
  assert.equal(planHeading("## C# ##\nTitle", 9), "C#");
  assert.equal(heading, "Личный кабинет");
  assert.equal(editText({ heading, quote: "10 МБ", replacement: "20 МБ" }), "Личный кабинет · «10 МБ» → «20 МБ»");
});

test("a missing adjacent condition produces an exact, reversible proposal for the new version", async () => {
  const { missingLines } = await import("../ui/js/types/plan-changes.js");
  const original = "## Publish\r\n- Up to 60 words.\r\n- Save drafts.\r\n- Show counter.";
  const newer = "## Publish\r\n- Up to 80 words.\r\n- Show counter.";
  const start = original.indexOf("60");
  const change = { id: "x", start, end: start+2, quote:"60", replacement:"80" };
  const lost = missingLines({text: original, edits: [change]}, newer);
  assert.equal(lost.length, 1);
  assert.equal(lost[0].number, 3);
  assert.equal(lost[0].line, "- Save drafts.");
  const e = lost[0].restore;
  assert.ok(plan.validPlanAnswer({ plan:{ text:newer } }, revise({ ...e, id:"draft" })));
  assert.equal(newer.slice(0,e.start) + e.replacement + newer.slice(e.end), original.replace("60","80"));
  assert.equal(missingLines({ text:"a\nb\nc", edits:[] }, "a\nb")[0].restore.replacement, "b\nc");
  assert.equal(missingLines({ text:"a\nb", edits:[] }, "b")[0].restore.replacement, "a\nb");
});

test("no lost-line alert for an explicit deletion, a move, a blank line or a list marker change", async () => {
  const { missingLines } = await import("../ui/js/types/plan-changes.js");
  const before = "Top\n- Save drafts.\n\nFooter";
  const e = { id:"x", start:4, end:18, quote:"- Save drafts.", replacement:"" };
  assert.deepEqual(missingLines({ text:before, edits:[e] }, "Top\nFooter"), []);
  for (const other of ["Top\nFooter\n- Save drafts.", "Top\n* Save drafts.\nFooter", "Top\n- Save drafts.\nFooter"]) {
    assert.deepEqual(missingLines({ text:before, edits:[] }, other), []);
  }
});

test("one retained copy under a different heading cannot hide a missing condition", async () => {
  const { missingLines } = await import("../ui/js/types/plan-changes.js");
  const saved = "- Save the draft.";
  const text = ["## Guests", saved, "## Owners", saved].join("\n");
  for (const [after, number] of [
    ["## Guests\n## Owners\n" + saved, 2],
    ["## Guests\n" + saved + "\n## Owners", 4],
  ]) {
    const losses = missingLines({ text, edits: [] }, after);
    assert.deepEqual(losses.map(item => item.number), [number]);
    const e = losses[0].restore;
    assert.equal(after.slice(0, e.start) + e.replacement + after.slice(e.end), text);
  }
  assert.deepEqual(missingLines({ text, edits: [] }, text.replaceAll("- ", "* ")), []);
});

test("matching neighbors under the wrong heading cannot close a plan edit", () => {
  const block = (name, value) => "## " + name + "\n- Edit notes.\n- Max " + value + " words.\n- Save drafts.";
  const before = block("Guests", 60) + "\n" + block("Owners", 90);
  const start = before.indexOf("60");
  const e = { id:"x", start, end:start + 2, quote:"60", replacement:"80" };
  assert.equal(evidence(before, before.replace("60", "80"), e), "matches");
  assert.notEqual(evidence(before, block("Guests",40) + "\n" + block("Owners",80), e), "matches");
  const nested = "# Guests\n" + block("Limits",60);
  const index = nested.indexOf("60");
  const edit = { ...e, start:index, end:index+2 };
  assert.notEqual(evidence(nested, "# Owners\n" + block("Limits",80), edit), "matches");
  assert.notEqual(evidence(nested, "# Guests\n" + block("Limits",40) + "\n" + block("Limits",80), edit), "matches");
});
