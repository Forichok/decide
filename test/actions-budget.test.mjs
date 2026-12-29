import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createRoots } from "../lib/assets.mjs";
import { openProject } from "../lib/project.mjs";
import { normalizeSpec } from "../lib/spec.mjs";
import { createStore } from "../lib/store/rounds.mjs";

test("reopening a previously fitted round uses the estimate for its saved questions", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "decide-fit-"));
  const home = join(dir, "home");
  const root = join(dir, "project");
  mkdirSync(root);
  const project = openProject(root, home);
  const open = () => createStore({ home, roots: createRoots() });
  const original = open();
  const reopened = open();
  t.after(() => {
    original.close();
    reopened.close();
    rmSync(dir, { recursive: true, force: true });
  });

  const { spec } = normalizeSpec({ questions: Array.from({ length: 10 }, (_, i) => ({
    id: `q${i}`, title: `Question ${i}`, type: "text",
  })) });
  const round = original.create({ project, spec });
  const leftOut = spec.questions.slice(6).map(({ id, title }) => ({ id, title }));
  original.refit(round, 5);
  original.close();

  const file = join(round.dir, "spec.json");
  const saved = JSON.parse(readFileSync(file, "utf8"));
  assert.equal(saved.questions.length, 6);
  assert.equal(saved.estimateMin, 5);
  assert.deepEqual(saved.leftOut, leftOut);
  // Before the fix, refit kept the original estimate on disk.
  writeFileSync(file, JSON.stringify({ ...saved, estimateMin: spec.estimateMin }));

  assert.equal(reopened.load(), 1);
  const resumed = reopened.get(round.id).spec;
  assert.equal(resumed.estimateMin, 5);
  assert.equal(resumed.budget, 5);
  assert.deepEqual(resumed.leftOut, leftOut);
});

test("replaying a fitted round keeps patch anchors and filters out omitted questions", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "decide-fit-patch-"));
  const home = join(dir, "home");
  const root = join(dir, "project");
  mkdirSync(root);
  const project = openProject(root, home);
  const open = () => createStore({ home, roots: createRoots() });
  const original = open();
  const reopened = open();
  t.after(() => {
    original.close();
    reopened.close();
    rmSync(dir, { recursive: true, force: true });
  });

  const text = (id, priority = 2) => normalizeSpec({ questions: [{ id, title: id, type: "text", priority }] }).spec.questions[0];
  const { spec } = normalizeSpec({ questions: ["first", "second", "third"].map((id) => ({
    id, title: id, type: "text", priority: id === "second" ? 1 : 2,
  })) });
  const round = original.create({ project, spec });
  original.patch(round, { ops: [
    { add: { item: text("before", 1), before: "first" } },
    { add: { item: text("extra"), after: "third" } },
  ] });
  original.saveAnswer(round, { qid: "extra", answer: { text: "Venue confirmation" } });
  original.patch(round, { ops: [{ stale: ["extra"] }] });
  assert.deepEqual(original.roundView(round).stale, ["extra"]);
  const eventFile = join(round.dir, "events.jsonl");
  const events = readFileSync(eventFile, "utf8");
  assert.deepEqual(original.refit(round, 2), { kept: 2, leftOut: 3 });
  assert.equal(readFileSync(eventFile, "utf8"), events);
  original.close();

  assert.equal(reopened.load(), 1);
  const resumed = reopened.get(round.id);
  const view = reopened.roundView(resumed);
  assert.deepEqual(view.items.map((entry) => entry.id), ["before", "second"]);
  assert.deepEqual(view.stale, []);
  assert.deepEqual(view.answers, {});
  assert.equal(view.estimateMin, 2);
  const reuse = () => reopened.patch(resumed, { ops: [{ add: { item: text("extra"), after: "before" } }] });
  assert.throws(reuse, (error) => error.status === 400 && /extra.*left out.*new id/i.test(error.message));
  assert.equal(readFileSync(eventFile, "utf8"), events);
  reopened.patch(resumed, { ops: [{ add: { item: text("next"), after: "before" } }] });
  assert.deepEqual(reopened.roundView(resumed).items.map((entry) => entry.id), ["before", "next", "second"]);
});

test("a fitted round excludes a stale tab's answer from the restored draft and final result", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "decide-fit-submit-"));
  const home = join(dir, "home");
  const root = join(dir, "project");
  mkdirSync(root);
  const project = openProject(root, home);
  const open = () => createStore({ home, roots: createRoots() });
  const original = open();
  const reopened = open();
  t.after(() => {
    original.close();
    reopened.close();
    rmSync(dir, { recursive: true, force: true });
  });

  const { spec } = normalizeSpec({ questions: [
    { id: "keep", title: "Which start time?", type: "text", priority: 1 },
    { id: "omit", title: "What should the print proof say?", type: "text", priority: 3 },
  ] });
  const round = original.create({ project, spec });
  const answers = { keep: { text: "20:00" }, omit: { text: "Old proof copy" } };
  const comment = "Check with the venue.";
  const draft = { answers, comment };
  original.saveDraft(round, draft);
  assert.deepEqual(original.refit(round, 1), { kept: 1, leftOut: 1 });
  original.saveDraft(round, draft);
  original.close();
  assert.equal(reopened.load(), 1);
  const resumed = reopened.get(round.id);
  const restored = { draft: resumed.draft, answers: resumed.answers };
  const result = reopened.finish(resumed, { answers, comment });
  const kept = { keep: answers.keep };
  const leftOut = [{ id: "omit", title: "What should the print proof say?" }];
  assert.deepEqual(result.answers, kept);
  assert.deepEqual(result.leftOut, leftOut);
  assert.deepEqual(restored, { draft: { answers: kept, comment }, answers: kept });
  assert.match(result.digest, /\[keep\].*20:00/);
  assert.match(result.digest, /Not asked.*\[omit\]/);
  assert.doesNotMatch(result.digest, /Old proof copy/);
  assert.deepEqual(JSON.parse(readFileSync(resumed.answersFile, "utf8")).answers, kept);
  const final = await reopened.next(resumed);
  assert.equal(final.kind, "final");
  assert.deepEqual(final.payload.answers, kept);
  assert.equal(final.payload.digest, result.digest);
});
