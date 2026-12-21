import test from "node:test";
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import assert from "node:assert/strict";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { startDecide } from "../e2e/helpers.mjs";
import { createStore } from "../lib/store/rounds.mjs";
import { buildExport } from "../lib/export.mjs";
import { createRoots } from "../lib/assets.mjs";
import { openProject } from "../lib/project.mjs";
import { normalizeReview } from "../lib/review/spec.mjs";
import { normalizeVisual } from "../lib/visual/spec.mjs";

const issues = [{ id: "a", tracker: "Trailby", key: "JD-1", title: "MCP" }];
const patch = { ops: [{ upsertIssues: [
  { id: "a", status: "Open", relations: [{ kind: "blocks", ref: "b" }] },
  { id: "b", key: "JD-1", tracker: "Other", relations: [{ kind: "related", ref: "a" }] },
] }] };
const questions = [{ id: "q", title: "When?", options: ["Now", "Later"], issueRefs: ["a"] }];

async function setup(t) {
  const s = await startDecide({ name: "issues" });
  t.after(() => s.stop());
  return s;
}

const storeOf = s => createStore({ home: join(s.dir, "dh"), roots: createRoots() });
async function exported(s, id) {
  const { file, missing } = await s.must("POST", `/api/rounds/${id}/export`, {});
  assert.deepEqual(missing, []);
  const html = readFileSync(file, "utf8");
  return JSON.parse(html.match(/id="decide-export">(.+?)<\/script>/s)[1]).round;
}

test("MCP opens the example, updates Trailby and exports a read-only page", { timeout: 20000 }, async t => {
  const s = await setup(t);
  const client = spawn(process.execPath, [fileURLToPath(new URL("../mcp.mjs", import.meta.url))], {
    cwd: s.project, env: { ...process.env, HOME: join(s.dir, "home"), DECIDE_HOME: join(s.dir, "dh"),
      DECIDE_PORT: String(s.port), BROWSER: "none", DECIDE_NOTIFY: "0" },
  });
  t.after(() => client.kill());
  const lines = createInterface({ input: client.stdout })[Symbol.asyncIterator]();
  let seq = 0;
  async function rpc(method, params) {
    client.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: ++seq, method, params }) + "\n");
    const { id, result, error } = JSON.parse((await lines.next()).value);
    assert.equal(id, seq);
    assert.equal(error, undefined);
    assert.ok(!result.isError, result.content?.[0]?.text);
    return result;
  }
  async function tool(name, args) {
    const result = await rpc("tools/call", { name, arguments: { project: s.project, ...args } });
    return result.content[0].text;
  }
  const init = await rpc("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "test", version: "1" } });
  assert.match(init.instructions, /Trailby/);
  const spec = JSON.parse(readFileSync(new URL("../examples/issues.questions.json", import.meta.url)));
  const ready = await tool("ask", { spec, open: false });
  const round = ready.match(/Round (\S+)/)?.[1];
  assert.ok(round, ready);
  assert.equal((await s.round(round)).spec.issues.length, 24);
  await tool("explain", { round, text: "Refresh", issueRefs: ["TB-14"],
    patch: { ops: [{ upsertIssues: [{ id: "TB-14", status: "Reviewed" }] }] } });
  const current = await s.round(round);
  assert.equal(current.spec.issues.find(i => i.id === "TB-14").status, "Reviewed");
  assert.deepEqual(current.thread.at(-1).media.issueRefs, ["TB-14"]);
  const info = await tool("export", { round, out: join(s.project, "read.html") });
  assert.match(info, /offline for reading/);
  assert.doesNotMatch(info, /import|\.answers\.json/);
  assert.ok(existsSync(join(s.project, "read.html")));
  await s.must("POST", "/api/rounds/" + round + "/submit", {});
  assert.match(await tool("wait", { round }), /Closed collection/);
});

test("browse: explain publishes the catalogue before the reply, replays both and closes without a vote", async t => {
  const s = await setup(t);
  const id = await s.open({ title: "MCP", browse: true, issues });
  const url = `/api/rounds/${id}`;
  const msg = await s.must("POST", url + "/message", { text: "[a] What does this block?" });
  const events = await fetch(s.origin + "/api/events", { signal: AbortSignal.timeout(5000) });
  await s.explain(id, "", "See the blocker.", { askId: msg.id, issueRefs: "b", patch });
  const current = await s.round(id);
  assert.deepEqual(current.thread[1].media.issueRefs, ["b"]);
  assert.deepEqual(current.spec.issues[0], { ...issues[0], ...patch.ops[0].upsertIssues[0] });
  let stream = "";
  for await (const chunk of events.body.pipeThrough(new TextDecoderStream())) {
    stream += chunk;
    if (stream.includes("event: thread\n")) break;
  }
  const update = JSON.parse(stream.match(/event: round\ndata: (.+)/)[1]);
  assert.equal(update.round, id);
  assert.deepEqual(update.patch, { issues: current.spec.issues });
  for (const [path, key] of [["/api/state", "count"], ["/api/inbox", "total"]]) {
    const [row] = (await s.must("GET", path)).rounds;
    assert.equal(row.browse, true);
    assert.equal(row[key], 2);
    assert.equal(row.answered, null);
  }
  assert.deepEqual((await exported(s, id)).spec.issues, current.spec.issues);
  const reopened = storeOf(s);
  const back = reopened.get(id);
  assert.deepEqual(back.spec, current.spec);
  assert.deepEqual(reopened.publicThread(back), current.thread);
  reopened.close();
  const { result } = await s.must("POST", url + "/submit", {});
  assert.equal(result.browse, true);
  assert.deepEqual(result.answers, {});
  assert.match(result.digest, /Closed collection/);
  assert.equal(existsSync(join(current.dataDir, "journal.jsonl")), false);
});

test("questions: validate the whole change before appending, retain answers and export only reachable issues", async t => {
  const s = await setup(t);
  const id = await s.open({ title: "JD", issues, questions });
  const url = `/api/rounds/${id}`;
  await s.answer(id, "q", { selected: ["a"] });
  const before = await s.round(id);
  for (const body of [
    { issueRefs: "missing", patch }, { issueRefs: [1], patch }, { question: "missing", patch },
    ...[[], [{ key: "JD-2" }], [{ id: "a", url: "file:///etc/hosts" }],
      [{ id: "a", relations: [{ kind: "blocks", ref: "missing" }] }]].map(upsertIssues => ({ patch: { ops: [{ upsertIssues }] } })),
    { patch: { ops: [{ upsertIssues: [{ id: "a", accessToken: "private" }] }] } },
    { patch: { ops: [{ ...patch.ops[0], reason: { accessToken: "private" } }] } },
    { patch: { ops: [{ ...patch.ops[0], extra: "ignored" }] } },
    { patch: { ops: [{ set: { id: "q", issueRefs: "missing" } }] } },
    { patch: { ops: [{ set: { id: "q", options: [{ label: "No", issueRefs: "missing" }] } }] } },
    { patch: { ops: [{ add: { item: { id: "q2", title: "Next?", issueRefs: "missing" } } }] } },
    { patch: { ops: [...patch.ops, { addOptions: { question: "q", options: [{ label: "No", issueRefs: "missing" }] } }] } },
  ]) {
    const rejected = await s.call("POST", url + "/explain", { text: "Rejected.", ...body });
    assert.equal(rejected.status, 400, JSON.stringify(body));
    if (body.patch?.ops[0]?.set) assert.equal(rejected.data.issues[0].level, "error");
    assert.equal((await s.round(id)).seq, before.seq);
  }
  await s.explain(id, "q", "Now.", { patch, issueRefs: "b" });
  await s.patch(id, { upsertIssues: [{ id: "a", description: "</script> /r/12345678/no.png" }, { id: "private", title: "Private" }] });
  await s.patch(id, [{ set: { id: "q", issueRefs: "b" } }, { upsertIssues: [{ id: "b", assignee: "Alice" }] }]);
  const current = await s.round(id);
  assert.deepEqual(current.view.items[0].item.issueRefs, ["b"]);
  assert.deepEqual(current.spec.issues[1].assignee, { name: "Alice" });
  assert.deepEqual(current.answers, before.answers);
  assert.deepEqual(current.view.stale, ["q"]);
  assert.deepEqual(current.dialog[0].reply.issueRefs, ["b"]);
  const offline = await exported(s, id);
  assert.deepEqual(offline.spec.issues, current.spec.issues.slice(0, 2));
  assert.deepEqual(offline.dialog, []);
});

test("export uses the current question and brief, omitting replaced private issues", async t => {
  const s = await setup(t);
  const shared = { id: "shared", title: "Public summary" };
  const id = await s.open({ title: "JD", issues: [...issues, shared], questions });
  await s.patch(id, [{ set: { id: "q", issueRefs: "shared" } }, { brief: [{ text: "Public", issueRefs: "shared" }] }]);
  const { spec } = await exported(s, id);
  assert.deepEqual(spec.issues, [shared]);
  assert.deepEqual(spec.questions[0].issueRefs, ["shared"]);
  assert.deepEqual(spec.brief[0].issueRefs, ["shared"]);
  const { result } = await s.must("POST", "/api/rounds/" + id + "/submit", { answers: { q: { selected: ["a"] } } });
  assert.deepEqual(result.answers.q.issueRefs, ["shared"]);
  assert.match(result.digest, /\[q\] \[shared\]/);
  assert.deepEqual((await s.round(id)).spec.questions[0].issueRefs, ["shared"]);
});

test("swipe: validate push and patch references, preserve choices and report refs in batches and results", async t => {
  const s = await setup(t);
  const id = await s.open({ title: "Plan", issues, cards: [{ id: "q", title: "MCP?", left: "Later", right: "Now", issueRefs: "a" }] }, { mode: "swipe" });
  const url = `/api/rounds/${id}`;
  const before = await s.round(id);
  const card = { id: "q2", title: "Plan?", issueRefs: ["missing"] };
  assert.equal((await s.call("POST", url + "/push", { add: [card] })).status, 400);
  assert.equal((await s.call("POST", url + "/patch", { ops: [{ set: { id: "q", right: { label: "Yes", issueRefs: "missing" } } }] })).status, 400);
  assert.equal((await s.call("POST", url + "/patch", { ops: [{ brief: [{ text: "Result", issueRefs: [1] }] }] })).status, 400);
  assert.equal((await s.round(id)).seq, before.seq);
  await s.must("POST", url + "/swipe", { card: "q", side: "right" });
  await s.patch(id, patch.ops);
  const now = await s.round(id);
  assert.equal(now.spec.issues[0].status, "Open");
  assert.deepEqual(now.swipe.view.stale, []);
  assert.equal(now.spec.cards[0].rev, before.spec.cards[0].rev);
  const batch = await s.next(id);
  assert.deepEqual(batch.payload.entries[0].issueRefs, ["a"]);
  assert.match(batch.payload.digest, /\[q\] \[a\]/);
  assert.deepEqual((await s.must("POST", url + "/submit", {})).result.answers.q.issueRefs, ["a"]);
});

test("changing which issue a decision is about needs confirmation, even for the same swipe", async t => {
  const s = await setup(t);
  const id = await s.open({ title: "Plan", issues: [...issues, { id: "b" }, { id: "side" }],
    cards: [{ id: "q", title: "MCP?", left: "Later", right: { label: "Now", issueRefs: "side" }, issueRefs: "a" }] }, { mode: "swipe" });
  const url = "/api/rounds/" + id;
  await s.must("POST", url + "/swipe", { card: "q", side: "right" });
  const first = await s.next(id);
  await s.ack(id, first.seq);
  await s.patch(id, { set: { id: "q", issueRefs: "b" } });
  const changed = await s.round(id);
  assert.deepEqual(changed.swipe.view.stale, ["q"]);
  assert.deepEqual(changed.swipe.answers.q.issueRefs, ["a", "side"]);
  const waiting = s.next(id);
  // A later request acts as a barrier while the agent's long poll is open.
  await s.round(id);
  await s.must("POST", url + "/keep", { qid: "q" });
  assert.deepEqual((await s.round(id)).swipe.view.stale, []);
  const second = await waiting;
  assert.deepEqual(second?.payload.entries[0].issueRefs, ["b", "side"]);
  assert.deepEqual((await s.must("POST", url + "/submit", {})).result.answers.q.issueRefs, ["b", "side"]);
});

for (const mode of ["review", "visual"]) test(`${mode}: allow only catalogue edits, preserving the snapshot`, async t => {
  const s = await setup(t);
  const store = storeOf(s);
  const project = openProject(s.project, join(s.dir, "dh"));
  const range = { base: "a".repeat(40), head: "b".repeat(40) };
  const diff = "diff --git a/a.js b/a.js\n--- a/a.js\n+++ b/a.js\n@@ -1 +1 @@\n-old\n+new\n";
  const image = Buffer.from("89504e470d0a1a0a0000000d49484452", "hex");
  writeFileSync(join(s.project, "app.png"), image);
  const spec = mode === "review"
    ? normalizeReview({ title: "R", summary: "Edit.", issues, chapters: [{ id: "q", title: "C", summary: "Edit.", hunks: ["a.js"], issueRefs: "a" }] }).spec
    : normalizeVisual({ title: "V", summary: ["Edit."], issues, tasks: [{ id: "q", title: "C", issueRefs: "a", beforeText: "A", afterText: "B", steps: ["Open"], expected: "B",
      evidence: [{ id: "e", label: "E", viewport: "300x500", theme: "dark", state: "open", fixture: "demo", before: { image: "app.png" }, after: { image: "app.png" } }] }] }, range);
  const round = store.create({ project, spec, mode, snapshot: { meta: { format: 1, ...range }, patch: diff }, specFile: join(s.project, "spec.json") });
  store.close();
  const before = await s.round(round.id);
  const url = `/api/rounds/${round.id}`;
  assert.equal((await s.call("POST", url + "/patch", { ops: [...patch.ops, { brief: [] }] })).status, 409);
  assert.equal((await s.round(round.id)).seq, before.seq);
  await s.patch(round.id, patch.ops);
  const after = await s.round(round.id);
  assert.deepEqual(after.spec, { ...before.spec, issues: after.spec.issues });
  assert.equal(after.spec.issues[0].status, "Open");
  if (mode === "review") assert.equal(readFileSync(join(round.dir, "review", "diff.patch"), "utf8"), diff);
  else assert.deepEqual(Buffer.from(await (await fetch(s.origin + after.spec.tasks[0].evidence[0].after.image)).arrayBuffer()), image);
});

test("offline: a tracker ID resembling a served URL is never looked up on disk", () => {
  const id = "/r/12345678/no.png";
  const spec = { title: "JD", issues: [{ id }], issueRefs: [id], questions: [] };
  const page = buildExport({ id: "q", spec }, () => assert.fail("unexpected file lookup"));
  assert.deepEqual(page.missing, []);
});
