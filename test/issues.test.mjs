import assert from "node:assert/strict";
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { readSpec } from "../lib/commands/shared.mjs";
import lint from "../lib/commands/lint.mjs";
import { normalizeReview } from "../lib/review/spec.mjs";
import { normalizeSpec } from "../lib/spec.mjs";
import { formatResult } from "../lib/prepare.mjs";
import { batchDigest, finalDigest, normalizeDeck, normalizePatch } from "../lib/swipe.mjs";
import { normalizeVisual } from "../lib/visual/spec.mjs";

const image = "data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==";
const issues = [
  { key: "JD-1", title: "Задача", tracker: "Jira", icon: image, assignee: "Ann", author: { name: "Kai", avatar: image },
    relations: [{ kind: "blockedBy", ref: "TB" }], fields: [{ label: "Queue", value: "QA" }], agent: { risks: ["Race"] },
    comments: [{ author: "Kai", text: "**Retry**" }], progress: { done: 0, total: 3 }, points: 0 },
  { id: "TB", key: "JD-1", tracker: "Trailby", relations: [{ kind: "needs", ref: "JD-1" }] },
  { id: "тест #3", tracker: "Future", title: "x".repeat(200) },
];
const round = { issues, issueRefs: "TB" };
const browse = { ...round, browse: true };
const errors = (result) => result.issues.filter((i) => i.level === "error").map((i) => i.where + " " + i.message);
const task = { id: "t", title: "T", beforeText: "B", afterText: "A", steps: ["Go"], expected: "Ok", manualOnly: true, issueRefs: "JD-1" };
const visual = { ...round, title: "T", summary: ["Diff"], tasks: [task] };

test("browse reads summaries without questions, preserves cyclic refs, normalizes people and keeps local ids independent", () => {
  const snapshot = structuredClone(browse);
  const out = normalizeSpec(browse);
  assert.deepEqual(errors(out), []);
  assert.deepEqual(out.spec.questions, []);
  assert.equal(out.spec.browse, true);
  assert.equal(out.spec.lang, "ru");
  assert.deepEqual(out.spec.issueRefs, ["TB"]);
  assert.deepEqual(out.spec.issues, [{ ...issues[0], id: "JD-1", assignee: { name: "Ann" }, comments: [{ author: { name: "Kai" }, text: "**Retry**" }] }, ...issues.slice(1)]);
  assert.deepEqual(browse, snapshot);
  for (const raw of [{ issues }, { browse: true }, { browse: true, issues: [] }, { ...browse, questions: [{ type: "confirm" }] }, { ...browse, browse: "true" }, { ...browse, questions: {} }])
    assert.ok(errors(normalizeSpec(raw)).length, JSON.stringify(raw));
});

test("questions, options, sides and brief entries share issueRefs, including push", () => {
  const brief = [{ text: "Why", issueRefs: "TB" }];
  const questions = [{ issueRefs: "TB", options: [{ label: "A", issueRefs: ["JD-1", "тест #3"] }] }];
  const q = normalizeSpec({ ...round, questions, brief });
  assert.deepEqual(errors(q), []);
  assert.deepEqual(q.spec.questions[0].issueRefs, ["TB"]);
  assert.deepEqual(q.spec.questions[0].options[0].issueRefs, ["JD-1", "тест #3"]);
  assert.deepEqual(q.spec.brief[0].issueRefs, ["TB"]);
  const cards = [{ id: "a", title: "Plan?", issueRefs: "TB", left: "No", right: { label: "Yes", issueRefs: "JD-1" } }];
  const swipe = normalizeDeck({ ...round, cards, brief });
  assert.deepEqual(errors(swipe), []);
  assert.deepEqual(swipe.deck.cards[0].issueRefs, ["TB"]);
  assert.deepEqual(swipe.deck.cards[0].right.issueRefs, ["JD-1"]);
  assert.deepEqual(swipe.deck.brief[0].issueRefs, ["TB"]);
  const pushed = normalizePatch({ add: cards, brief });
  assert.deepEqual(errors(pushed), []);
  assert.deepEqual(pushed.patch.add, swipe.deck.cards);
  assert.match(errors(normalizeDeck({ cards })).join(), /cards\[0\]\.right\.issueRefs/);
  const bare = errors(normalizeSpec({ questions, brief })).join();
  assert.match(bare, /questions\[0\]\.options\[0\]\.issueRefs/);
  assert.match(bare, /brief\[0\]\.issueRefs/);
  assert.match(errors(normalizePatch({ brief: [{ issueRefs: "TB" }] })).join(), /brief\[0\].*text/);
  assert.match(errors(normalizeSpec({ ...round, budget: 0.1, questions: [...questions, { type: "confirm", issueRefs: "missing" }] })).join(), /questions\[1\]\.issueRefs/);
});

test("review chapters and visual tasks have their own ids and reject missing issue refs in lint", async () => {
  const chapters = [{ title: "T", summary: "S", hunks: ["x"], issueRefs: "TB" }];
  const review = normalizeReview({ ...round, summary: "Summary", chapters });
  assert.deepEqual(errors(review), []);
  assert.deepEqual(review.spec.chapters[0].issueRefs, ["TB"]);
  assert.deepEqual(review.spec.issueRefs, ["TB"]);
  assert.match(errors(normalizeReview({ chapters })).join(), /chapters\[0\]\.issueRefs/);
  assert.deepEqual(normalizeVisual(visual).tasks[0].issueRefs, ["JD-1"]);
  assert.deepEqual(normalizeVisual(visual).issueRefs, ["TB"]);
  const broken = { ...visual, tasks: [{ ...task, issueRefs: "t" }] };
  assert.throws(() => normalizeVisual(broken), /tasks\[0\]\.issueRefs/);
  const ctx = { project: { top: process.cwd() } };
  assert.equal((await lint.run({ spec: visual }, ctx)).exit, 0);
  const result = await lint.run({ spec: broken }, ctx);
  assert.equal(result.exit, 1);
  assert.match(result.text, /tasks\[0\]\.issueRefs/);
});

test("malformed catalogues fail with a field path, never a secret value", () => {
  for (const [raw, path] of [
    [{ issues: {} }, "issues"], [{ issues: [null] }, "issues[0]"], [{ issues: [{}] }, "issues[0]"],
    [{ issues: [{key:"a"}, {key:"a"}] }, "issues[1]"], [{ issueRefs: [1] }, "issueRefs"], [{ issueRefs: "" }, "issueRefs"],
    ...[
      [{ statusGroup: "urgent" }, "statusGroup"], [{ points: "1" }, "points"], [{ criteria: [42] }, "criteria[0]"],
      [{ agent: { risks: "yes" } }, "agent.risks"], [{ progress: { done: 2, total: 1 } }, "progress"],
      [{ relations: [{ kind: "child", ref: "missing" }] }, "relations[0].ref"], [{ relations: [{ kind: "child" }] }, "relations[0]"],
      [{ author: { avatar: image } }, "author"], [{ comments: [{ text: {} }] }, "comments[0].text"],
      [{ token: "secret123" }, "issues[0]"], [{ fields: [{ label: "API key", value: "secret123" }] }, "fields[0]"],
      [{ attachments: [{ name: "x", url: "file:///etc/hosts" }] }, "attachments[0].url"],
      [{ changes: [{ label: "MR", url: "https://secret123@example.org" }] }, "changes[0].url"],
      [{ url: "https://org.test/a?access_token=secret123" }, "url"], [{ url: "javascript:alert(1)" }, "url"],
      [{ description: "[Doc](https://user:secret123@org.test)" }, "description"],
      [{ attachments: [{ name: "x", url: "https://files.test/a?X-Goog-Signature=secret123" }] }, "attachments[0].url"],
      [{ comments: [{ text: "[Report](https://files.test/a?X-Goog-Credential=secret123)" }] }, "comments[0].text"],
      [{ icon: "https://tracker.test/pixel" }, "icon"], [{ assignee: { name: "A", avatar: "data:image/png;base64,Zm9v" } }, "assignee.avatar"],
      [{ attachments: [{ name: "x", image: "data:image/svg+xml;base64,PHN2Zy8+" }] }, "attachments[0].image"],
    ].map(([entry, path]) => [{ issues: [{ id: "a", ...entry }] }, path]),
  ]) {
    const result = normalizeSpec({ browse: true, issues, ...raw });
    const text = errors(result).join();
    assert.ok(text.includes(path), path + " in " + text);
    assert.doesNotMatch(JSON.stringify(result), /secret123/);
  }
});

test("MCP rejects unsafe tracker data before writing the inline spec", (t) => {
  const dataDir = mkdtempSync(join(tmpdir(), "decide-inline-"));
  t.after(() => rmSync(dataDir, { recursive: true, force: true }));
  assert.throws(() => readSpec({ spec: { browse: true, issues: [{ key: "a", token: "private" }] } }, { dataDir }), /issues\[0\]/);
  assert.throws(() => readSpec({ spec: { questions: [{ issueRefs: [{ token: "private" }] }] } }, { dataDir }), /issueRefs/);
  assert.deepEqual(readdirSync(dataDir), []);
});

test("the collection result keeps the thread and path without reporting votes", () => {
  const digest = "Closed collection: JD\n\nThe conversation:\nMore? (NOT answered)";
  const result = formatResult({ browse: true, digest, answers: {} }, "demo.answers.json");
  assert.equal(result, digest + "\n\nFull JSON: demo.answers.json");
});

test("swipe digests identify the issues attached to each answer", () => {
  const deck = { cards: [{ id: "c1", title: "Plan?", right: { label: "Yes" } }] };
  const entry = { card: "c1", side: "right", issueRefs: ["JD-1", "TB"] };
  const line = batchDigest(deck, [entry]);
  assert.match(line, /\[c1\] \[JD-1, TB\] Plan/);
  assert.equal(finalDigest(deck, { c1: entry }), line);
});
