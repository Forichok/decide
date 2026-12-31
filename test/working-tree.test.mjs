import { taskDigest } from "../lib/task-flow.mjs";
import { formatReviewResult } from "../lib/review/digest.mjs";
import { open as openFile } from "node:fs/promises";
import { workingNewer } from "../lib/review/working-tree.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { api, findServer } from "../lib/client.mjs";
import { findDecision } from "../lib/journal.mjs";
import { outline } from "../lib/review/outline.mjs";
import { parsePatch } from "../lib/review/patch.mjs";
import { takeSnapshot } from "../lib/review/snapshot.mjs";
import { startServer } from "../lib/server.mjs";
import { normalizeSpec } from "../lib/spec.mjs";
import { asPage, homeOf, repoWithWorktree } from "./helpers.mjs";
import { toolList, runCommand } from "../lib/commands/index.mjs";

delete process.env.DECIDE_PORT;
process.env.DECIDE_NOTIFY = "0";

async function setup(t) {
  const { dir, wt: top, git } = await repoWithWorktree(t);
  const write = (file, text) => writeFileSync(join(top, file), text);
  write("limit.js", "limit = 60\n");
  write("counter.js", "const count = 0\n");
  write("removed.txt", "old\n");
  write(".gitignore", ".env\n");
  git(top, "add", ".");
  git(top, "commit", "-qm", "base");
  write("limit.js", "limit = 70\n");
  git(top, "add", "limit.js");
  write("limit.js", "limit = 80\n");
  write("counter.js", "const count = 1\n");
  write("чужой file.txt", "don't reveal until added\n");
  write(".env", "private\n");
  unlinkSync(join(top, "removed.txt"));
  const home = homeOf(dir);
  mkdirSync(home, { recursive: true });
  const workingTree = { files: ["limit.js"], mixed: ["limit.js"] };
  const raw = { title: "Check publication", workingTree, chapters: [
    { id: "limit", title: "Publishing", summary: "Check the limit", hunks: ["limit.js"] },
  ] };
  return { dir, home, top, workingTree, raw, write, git: (...args) => git(top, ...args) };
}

async function live(t, home) {
  let apiInfo, server;
  const start = async () => {
    await server?.stop();
    server = await startServer({ home, embedded: true });
    apiInfo = await findServer(home);
  };
  await start();
  t.after(() => server.stop());
  const get = path => api(apiInfo, "/api/rounds/" + path);
  const post = (path, body) => api(apiInfo, "/api/rounds" + path, { method: "POST", body });
  const fromPage = (path, body) => fetch("http://127.0.0.1:" + server.port + "/api/rounds/" + path, {
    method: "POST", headers: asPage(server.port), body: JSON.stringify(body),
  });
  return { start, get, post, fromPage };
}

test("working tree outline describes only selected files, includes staged and unstaged changes, leaves git untouched", async t => {
  const { top, workingTree, git } = await setup(t);
  const before = git("diff", "--cached");
  const index = readFileSync(git("rev-parse", "--git-path", "index").trim());
  const result = await outline({ top, workingTree });
  const info = result.snapshot.workingTree;
  assert.deepEqual(result.pieces.map(p => p.file), ["limit.js"]);
  assert.deepEqual(info.files, workingTree.files);
  assert.deepEqual(info.mixed, workingTree.mixed);
  assert.deepEqual(info.other.sort(), ["counter.js", "removed.txt", "чужой file.txt"]);
  assert.match(result.snapshot.head, /^[a-f0-9]{64}$/);
  assert.equal(result.skeleton.workingTree.version, result.snapshot.head);
  assert.match(JSON.stringify(result.pieces), /limit = 80/);
  assert.doesNotMatch(JSON.stringify(result), /don't reveal|private|limit = 70/);
  assert.deepEqual(readFileSync(git("rev-parse", "--git-path", "index").trim()), index);
  assert.equal(git("diff", "--cached"), before);
  const s = await takeSnapshot({ top, workingTree: { files: ["removed.txt", "чужой file.txt"] } });
  assert.deepEqual(parsePatch(s.patch).map(f => [f.path, f.status]), [["removed.txt","deleted"],["чужой file.txt","added"]]);
  const tools=Object.fromEntries(toolList().map(t=>[t.name,t.inputSchema.properties]));
  assert.ok(tools.outline.files && tools.review.spec.properties.workingTree);
  const command = await runCommand("outline", {project:top,files:workingTree.files,mixed:workingTree.mixed}, {noticeProject:top,cli:false});
  assert.equal(command.structuredContent.snapshot.head,result.snapshot.head);
});

test("working snapshots refuse unknown, ignored, unsafe or stale paths without scanning their contents", async t => {
  const { top, workingTree, write } = await setup(t);
  symlinkSync(join(top,".env"),join(top,"shortcut"));
  for (const file of ["unknown",".env","../elsewhere","shortcut",".git/config","*","limit.js/../counter.js"])
    await assert.rejects(takeSnapshot({ top, workingTree: { files: [file] } }), /file|path|link|outside|changed/i);
  await assert.rejects(takeSnapshot({top,workingTree,base:"HEAD"}), /base/);
  await assert.rejects(takeSnapshot({top,workingTree,previous:"1-123abc"}), /previous/);
  const { skeleton }=await outline({top,workingTree});
  write("limit.js","limit = 81\n");
  await assert.rejects(takeSnapshot({top,workingTree:skeleton.workingTree}), /changed|stale/);
});

test("a visible review reuses unchanged file metadata, approval always checks bytes", async t => {
  const { top, workingTree, write } = await setup(t);
  const { meta } = await takeSnapshot({ top, workingTree });
  const file = await openFile(join(top, "limit.js"));
  const reads = t.mock.method(Object.getPrototypeOf(file), "readFile");
  await file.close();
  assert.equal(await workingNewer(top, meta, { display: true }), null);
  const seen = reads.mock.callCount();
  assert.equal(await workingNewer(top, meta, { display: true }), null);
  assert.equal(reads.mock.callCount(), seen);
  assert.equal(await workingNewer(top, meta), null);
  assert.ok(reads.mock.callCount() > seen);
  write("limit.js", "limit = 81\n");
  assert.ok((await workingNewer(top, meta, { display: true }))?.workingTree);
  write("limit.js", "limit = 80\n");
  assert.equal(await workingNewer(top, meta, { display: true }), null);
});

test("the review page and journal only associate a check exit with its snapshot", async t => {
  const { top, home, raw, write, workingTree } = await setup(t);
  const { get, post } = await live(t, home);
  const task = "Publishing";
  const { spec: choiceSpec } = normalizeSpec({ task, title: "Publishing choices", questions: [
    { id: "limit", type: "text", title: "Maximum length" },
    { id: "older", type: "text", title: "Previous length" },
  ] });
  const { id: choices } = await post("", { project: top, open: false, spec: choiceSpec });
  await post("/" + choices + "/submit", { answers: { limit: { text: "80 words" }, older: { text: "70 words" } } });
  const { snapshot: { head: version } } = await outline({ top, workingTree });
  const evidence = { target: "limit", at: "limit.js:1", check: "npm test", status: "met" };
  const spec = { ...raw, task, chapters: [{ ...raw.chapters[0], focus: [{ at: evidence.at, note: "Publication limit" }] }],
    checks: [{ command: evidence.check, exit: 0 }], outcomes: [
      { ...evidence, decision: choices + "/limit", result: "80 words", version },
      { ...evidence, decision: choices + "/older", result: "70 words", version: "0".repeat(64) },
    ] };
  const { id } = await post("", { mode: "review", project: top, spec, open: false });
  const first = await get(id);
  const current = flow => flow.decisions.find(row => row.id === choices + "/limit").outcome;
  const stale = flow => flow.decisions.find(row => row.id === choices + "/older").outcome;
  assert.equal(current(first.flow).exit, 0);
  assert.equal(current(first.flow).status, "met");
  assert.equal(stale(first.flow).gap, "version");
  assert.equal(stale(first.flow).exit, undefined);

  write("limit.js", "limit = 90\n");
  const { result } = await post("/" + id + "/submit", { version, verdict: "return", note: "Recheck the changed file" });
  const guide = formatReviewResult(result, "answers.json");
  assert.doesNotMatch(guide, /then commit|new head/);
  assert.match(guide, /outline.*files/i);
  const final = current((await get(id)).flow);
  assert.equal(final.status, "open");
  assert.equal(final.gap, "version");
  assert.equal(final.exit, undefined);
  const action = taskDigest({ dataDir:first.dataDir }, task, 5, "revision");
  assert.match(action, /outline.*files/i);
  assert.doesNotMatch(action, /with previous/);
  assert.deepEqual(findDecision(first.dataDir, id).outcomes[0], final);
});

test("the owner can add a file to this review, old tabs cannot approve it, and saved bytes survive a restart",async t=>{
  const { top,home,raw,write } = await setup(t);
  const { start,get,post,fromPage }=await live(t,home);
  const opened = await post("",{mode:"review",project:top,spec:raw,open:false});
  const { id } = opened;
  const first = await get(id);
  const version = first.review.snapshot.head;
  assert.deepEqual(first.review.snapshot.workingTree.files, ["limit.js"]);
  const scope={version,files:["чужой file.txt"]};
  assert.equal((await fromPage(id+"/include",scope)).status,403);
  await assert.rejects(post("/"+id+"/include",{version,files:[".env"]}),/file|changed|offered/i);
  await post("/"+id+"/include",scope);
  const expanded=await get(id);
  assert.notEqual(expanded.review.snapshot.head,version);
  assert.deepEqual(expanded.review.snapshot.workingTree.files,["limit.js","чужой file.txt"]);
  await assert.rejects(post("/"+id+"/submit",{version,verdict:"approve"}), /version|changed/i);
  write("limit.js","limit = 100\n");
  await start();
  const after = await get(id);
  assert.ok(after.review.newer);
  assert.equal((await get(id+"/file?path=limit.js&side=new")).text,"limit = 80\n");
  assert.equal((await get(id+"/file?path=limit.js&side=old")).text,"limit = 60\n");
  await assert.rejects(get(id+"/file?path=counter.js&side=new"),/snapshot|file/);
  const next=expanded.review.snapshot.head;
  await assert.rejects(post("/"+id+"/submit",{version:next,verdict:"approve"}), /changed|stale/);
  const sent=await post("/"+id+"/submit",{version:next,verdict:"return",note:"Recheck changed file"});
  assert.match(sent.result.digest,/working tree/i);
  assert.deepEqual(sent.result.range.workingTree.files,["limit.js","чужой file.txt"]);
  assert.doesNotMatch(JSON.stringify(sent.result.range),/counter.js|removed.txt/);
});

test("a stale decision blocks approval but keeps review comments and the owner's return",async t=>{
  const { top,home,raw,workingTree } = await setup(t);
  const { get,post } = await live(t,home);
  const task = "Drafts";
  const question = {id:"limit",title:"Limit",type:"text"};
  const ask = async (q,text) => {
    const {spec} = normalizeSpec({title:"Limit",task,questions:[q]});
    const {id} = await post("",{project:top,open:false,spec});
    await post("/"+id+"/submit",{answers:{limit:{text}}});
    return id;
  };
  const id = await ask(question,"60");
  const decision = id+"/limit";
  const {snapshot:{head:version}} = await outline({top,workingTree});
  const evidence = {decision,result:"60 allowed",check:"unit",version,status:"met"};
  const review = await post("",{project:top,open:false,mode:"review",spec:{ ...raw,task,
    chapters:[{...raw.chapters[0],focus:[{at:"limit.js:1",note:"limit"}]}],checks:[{command:"unit",exit:0}],
    outcomes:[{...evidence,target:"limit",at:"limit.js:1"}] }});
  await post("/"+review.id+"/comment",{hunk:"h1",kind:"fix",text:"Make this match the new range."});
  await ask({...question,amends:decision},"80");
  assert.deepEqual((await get(review.id)).flow.outdated,[decision]);
  for (const verdict of ["approve","nits"])
    await assert.rejects(post("/"+review.id+"/submit",{verdict,version}),/changed|current|decision/i);
  const note = "Please use the new limit";
  const {result} = await post("/"+review.id+"/submit",{version,verdict:"return", note});
  assert.equal(result.note,note);
  assert.match(result.digest,/Make this match/);
  assert.match(result.digest,/changed decision|decision.*changed/i);
  assert.deepEqual(findDecision((await get(review.id)).dataDir,review.id).outcomes,[]);
  const project = {root:top,top,dataDir:(await get(review.id)).dataDir};
  const adr = await runCommand("adr",{project:top},{project,cli:false,noticeProject:top});
  assert.match(adr.text,/Wrote/);
  const doc = readFileSync(adr.text.match(/Wrote (.+?\.md)/)[1],"utf8");
  assert.match(doc,/80/);
  assert.doesNotMatch(doc,/60 allowed/);
});
