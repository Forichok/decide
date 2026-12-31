import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, realpathSync } from "node:fs";
import { prepareDeck, prepareSpec } from "../lib/prepare.mjs";
import { normalizeReview } from "../lib/review/spec.mjs";
import { normalizeVisual } from "../lib/visual/spec.mjs";
import { startServer } from "../lib/server.mjs";
import { openProject } from "../lib/project.mjs";
import { buildGraph, readJournal, overlaps } from "../lib/journal.mjs";
import { api, findServer } from "../lib/client.mjs";
import { runCommand, toolList } from "../lib/commands/index.mjs";
import { asPage, homeOf, scratchDir } from "./helpers.mjs";

delete process.env.DECIDE_PORT;
process.env.DECIDE_NOTIFY = "0";
const task = "Field notes";
const q = (id, title) => ({ id, title, type: "text" });
const questions = [q("limit","Publication limit"), q("save","Save drafts"), { ...q("counter","Counter label"), dependsOn:["limit"] }];
const raw = { title:"Editor", task, questions };
const answers = { limit:{text:"60 words"}, save:{text:"any length"}, counter:{text:"Include limit"} };
const opts = { specDir:process.cwd(), shots:false };

async function lab(t) {
  const dir = realpathSync(await scratchDir(t));
  const home = homeOf(dir);
  mkdirSync(home, { recursive:true });
  const project = openProject(dir,home);
  let live;
  let srv;
  const start = async () => {
    await live?.stop();
    live = await startServer({ home, embedded:true });
    srv = await findServer(home);
  };
  await start();
  t.after(() => live.stop());
  const get = path => api(srv, "/api/"+path);
  const open = async (input = raw, root=dir) => {
    const {spec, errors} = await prepareSpec(input,{specDir:dir,shots:false});
    assert.deepEqual(errors,[]);
    return api(srv,"/api/rounds",{method:"POST",body:{project:root,spec,open:false,live:true}});
  };
  const page = async (route,body,status=200) => {
    const res = await fetch("http://127.0.0.1:"+live.port+"/api/"+route,{method:"POST",headers:asPage(live.port),body:JSON.stringify(body)});
    const out=await res.json();
    assert.equal(res.status,status,JSON.stringify(out));
    return out;
  };
  const submit = (id, data=answers, status)=>page("rounds/"+id+"/submit",{answers:data},status);
  const history = async (args={})=>(await runCommand("history",{project:dir,task,...args},{project,noticeProject:dir,cli:false})).text;
  return {dir,home,project,start,get,open,submit,history,page};
}

test("task-scoped decisions are shared by all four modes and the agent can look up their IDs", async () => {
  const result = await prepareSpec(raw,opts);
  assert.deepEqual(result.errors,[]);
  assert.equal(result.spec.task,task);
  const {deck,errors}=await prepareDeck({task,goal:"Draft",cards:[{id:"save",title:"Save?",left:"No",right:"Yes",why:"Storage"}]},opts);
  assert.deepEqual(errors,[]);
  assert.equal(deck.task,task);
  const outcomes=[{decision:"8-ffeedd/save",result:"Kept at 81",status:"met",check:"Saved",target:"test"}];
  const review = normalizeReview({title:"Review",task,outcomes,chapters:[{id:"test",title:"Storage",summary:"Change",hunks:["H1"]}]});
  assert.equal(review.spec.task,task);
  assert.deepEqual(review.spec.outcomes,outcomes);
  const visual = normalizeVisual({title:"Check",task,outcomes,summary:["Changes"],tasks:[
    { id:"test", title:"Storage", manualOnly:true, steps:["Reload"], beforeText:"Empty", afterText:"Saved draft", expected:"Text returns" },
  ]}, {});
  assert.equal(visual.task,task);
  assert.deepEqual(visual.outcomes,outcomes);
  const tools=Object.fromEntries(toolList().map(t=>[t.name,t.inputSchema.properties]));
  assert.ok(tools.ask.spec.properties.task && tools.swipe.spec.properties.task && tools.history.task);
});

test("replacing one confirmed answer survives a new session and leaves its siblings active",async t=>{
  const {project,open,get,history,start,submit}=await lab(t);
  const {id}=await open();
  await submit(id);
  await submit((await open({...raw,task:"Other"})).id, {...answers,save:{text:"another task"}});
  const amends=id+"/limit";
  const revision={...raw,questions:[{...questions[0],amends}]};
  const b=await open(revision);
  const before=await get("rounds/"+b.id);
  assert.deepEqual(before.flow.amendments[0].related.map(r=>r.id),[id+"/counter"]);
  assert.match(before.flow.amendments[0].answer,/60 words/);
  assert.equal(before.flow.decisions.length,3);
  assert.doesNotMatch(JSON.stringify(before.flow),/another task/);
  await submit(b.id,{limit:{text:"80 words"}});
  await start();
  const text=await history();
  assert.match(text,/80 words/);
  assert.match(text,/any length/);
  assert.match(text,/Include limit/);
  assert.doesNotMatch(text,/60 words|another task/);
  assert.doesNotMatch(await history({query:"Publication limit",status:"live"}),/60 words/);
  const all=readJournal(project,{task});
  const old=all.find(e=>e.round===id);
  const past=await history({status:"all"});
  assert.match(past,new RegExp("Superseded.*"+b.id+"/limit"));
  assert.match(old.records[0].answer,/60 words/);
  assert.equal(old.records[0].superseded.by,b.id+"/limit");
  assert.equal(old.records[1].superseded,undefined);
  assert.ok(buildGraph(all).edges.some(e=>e.from===b.id+"/limit"&&e.to===amends&&e.kind==="supersede"));
  assert.equal(overlaps(project,["Publication limit"],{task}).length,1);
  await assert.rejects(open(revision),/current|active|changed/i);
  await assert.rejects(open({...revision,task:"Other",questions:[{...questions[1],amends:id+"/save"}]}),/current|task|active/i);
});

test("a skipped revision stays provisional, a second browser cannot overwrite a newer decision",async t=>{
  const {dir,open,history,submit,page,project}=await lab(t);
  const {id}=await open();
  await submit(id);
  const decision=id+"/limit";
  const amend=()=>page("journal/revise",{project:dir,decision});
  const skip=await amend();
  await submit(skip.id,{limit:{flag:"skip"}});
  assert.match(await history(),/60 words/);
  assert.equal(overlaps(project,["Publication limit"],{task}).length,1,"a skipped amendment is not a second decision");
  const postponed=await amend();
  await submit(postponed.id,{limit:{flag:"later",revisit:"Check storage"}});
  assert.equal(overlaps(project,["Publication limit"],{task}).length,1);
  assert.doesNotMatch(await history(),new RegExp(postponed.id));
  const a=await amend();
  const b=await amend();
  await submit(a.id,{limit:{text:"90 words"}});
  const conflict=await submit(b.id,{limit:{text:"80 words"}},409);
  assert.match(conflict.error,/changed|current|conflict|active/i);
  assert.match(await history(),/90 words/);
  assert.doesNotMatch(await history(),/60 words|80 words/);
  await page("journal/revise",{project:dir,decision},409);
});

test("an ADR cannot certify an obsolete or proposed answer as accepted",async t=>{
  const { dir, project, open, submit }=await lab(t);
  const write=async round=>(await runCommand("adr",{project:dir,round},{project,noticeProject:dir,cli:false})).text;
  const first=await open();
  await submit(first.id);
  const revision={...raw,questions:[{...questions[0],amends:first.id+"/limit"}]};
  const skip=await open(revision);
  await submit(skip.id,{limit:{flag:"skip"}});
  await assert.rejects(write(skip.id),/decision|answer|approve/i);
  const next=await open(revision);
  await submit(next.id,{limit:{text:"80 words"}});
  await assert.rejects(write(first.id),/decision|replaced|current/i);
  assert.match(await write(next.id),/Wrote/);
});

test("amendments require an explicit earlier record, never a guess or a repeated target",async()=>{
  for (const questions of [
    [{...q("limit","Change"),amends:"limit"}],
    [{...q("one","Change"),amends:"1-abcdef/q"},{...q("two","Change"),amends:"1-abcdef/q"}],
    [{...q("one","Change"),amends:"1-abcdef/q",default:"unconfirmed"}],
  ]) assert.ok((await prepareSpec({...raw,questions},opts)).errors.length);
});

const planInput = (text, rest = {}) => ({title:"Editor",task,questions:[
  {id:"plan",type:"plan",title:"Publishing",plan:{text,...rest}},
]});
const edit = {id:"size",start:0,end:2,quote:"60",replacement:"80",comment:"longer"};
const revise = {plan:{planAction:"revise",edits:[edit]}};
const approve = {plan:{planAction:"approve",edits:[]}};

test("MCP distinguishes a requested plan revision from asking the same question again", async t => {
  const { dir, home, project, open, submit } = await lab(t);
  const title = "Guest photo limits";
  const scope = "Save photo drafts";
  const plan = { ...planInput("60 words").questions[0], title };
  const initial = await open({ ...raw, questions: [plan, q("drafts", scope)] });
  await submit(initial.id, { ...revise, drafts: { text: "Always" } });
  const next = { ...plan, plan: { text: "80 words", previous: initial.id } };
  const ask = async questions => (await runCommand("ask", {
    project: dir, open: false, spec: { ...raw, questions },
  }, { project, noticeProject: dir, cli: false, server: () => findServer(home) })).text;
  const followup = await ask([next]);
  assert.match(followup, /Now call wait/);
  assert.doesNotMatch(followup, /may contradict|Reuse the earlier answer|amends/);
  const mixed = await ask([next, q("drafts", scope)]);
  assert.match(mixed, /Save photo drafts.*looks like/);
  assert.doesNotMatch(mixed, /Guest photo limits.*looks like/);
  const repeated = await ask([plan]);
  assert.match(repeated, /Guest photo limits.*looks like/);
  assert.match(repeated, /plan\.previous/);
});

test("a missing or invalid answer cannot close an active plan or revision", async t => {
  const { open, submit, get } = await lab(t);
  const a = await open(planInput("60 words"));
  await submit(a.id, {}, 422);
  await submit(a.id, {plan:null}, 422);
  await submit(a.id, {plan:{...approve.plan,flag:"explain"}}, 422);
  await submit(a.id, {plan:{flag:"delegate"}}, 422);
  assert.equal((await get("rounds/" + a.id)).status, "pending");
  await submit(a.id, {plan:{flag:"skip"}});
  const parent = await open();
  await submit(parent.id);
  const child = await open({task,questions:[{...questions[0],amends:parent.id+"/limit"}]});
  await submit(child.id, {}, 422);
  await submit(child.id, {limit:{text:"a tentative answer",flag:"explain"}}, 422);
  await submit(child.id, {limit:{flag:"invalid"}}, 422);
  await submit(child.id, {limit:{text:"80 words"}});
  const conditioned = await open({task,questions:[
    { id:"see", title:"Edit plan?", options:[{id:"yes",label:"Yes"},{id:"no",label:"No"}] },
    { ...planInput("No edits").questions[0], showIf:{q:"see",in:["yes"]} },
  ]});
  await submit(conditioned.id, {see:{selected:["no"]}});
});

test("a previous plan comes only from the last answered round for this task, with exact edit IDs",async t=>{
  const {open,get,submit,start,history}=await lab(t);
  const a=await open(planInput("60 words"));
  await assert.rejects(open(planInput("80 words",{previous:a.id})),/active|current|answered/);
  const bad={plan:{...revise.plan,edits:[{...edit,quote:"50"}]}};
  await submit(a.id,bad,422);
  await submit(a.id,revise);
  await start();
  const next=planInput("80 words",{previous:a.id,replies:[{id:"size",status:"addressed",detail:"Changed to 80 words"}]});
  await assert.rejects(open({...next,task:"Other"}),/active|current|task/);
  await assert.rejects(open({...next,task:undefined}),/task/);
  await assert.rejects(open(planInput("80 words",{previous:a.id,replies:[{id:"fake",status:"open",detail:"x"}]})),/edit/);
  const b=await open(next);
  const c=await open(next);
  const round=await get("rounds/"+b.id);
  assert.deepEqual(round.spec.questions[0].plan.base,{round:a.id,text:"60 words",edits:[edit]});
  await submit(b.id,approve);
  await submit(c.id,approve,409);
  await assert.rejects(open(next),/active|current|changed/);
  assert.match(await history(),new RegExp(b.id+"/plan"));
  assert.doesNotMatch(await history(),new RegExp(a.id+"/plan"));
  assert.ok((await history()).includes(b.id+"/spec.json"),"the next agent can find the exact accepted plan");
  assert.doesNotMatch(await history({stage:"code"}),/task to outline/);
});

test("linked revisions cannot be forged, overwritten by a live patch, or exported with the old answer",async t=>{
  const {open,submit,page}=await lab(t);
  const a=await open(planInput("60 words"));
  await submit(a.id,revise);
  const b=await open(planInput("80 words",{previous:a.id}));
  await page("rounds/"+b.id+"/export",{},409);
  const { validatePatch }=await import("../lib/store/patch.mjs");
  const source=planInput("80 words",{previous:a.id});
  for (const op of [{set:{id:"plan",plan:{text:"oops"}}},{set:{id:"plan",type:"text"}},{add:{question:{id:"fake",amends:"1-abcdef/q"}}}]) {
    assert.ok(validatePatch(source,{ops:[op]}).some(i=>i.level==="error"));
  }
});

test("live brief updates never transmit a plan edit, a pending approval or an amended answer", async () => {
  const { replay, pendingAnswers } = await import("../lib/store/state.mjs");
  const spec = { live:true, questions:[...planInput("60 words").questions, {...questions[0],amends:"1-abcdef/limit"},questions[1]] };
  for (const plan of [{planDraft:{entry:edit}},revise.plan,approve.plan]) {
    const state = replay({id:"r",mode:"questions"},spec,[]);
    state.answers={plan,limit:{text:"80 words"},save:{text:"any length"}};
    assert.deepEqual(pendingAnswers(state),{save:{text:"any length"}});
  }
});
