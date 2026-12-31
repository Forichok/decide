import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createRoots } from "../lib/assets.mjs";
import { createStore } from "../lib/store/rounds.mjs";
import { appendJournal, findDecision } from "../lib/journal.mjs";
import { normalizeSpec } from "../lib/spec.mjs";
import { normalizeVisual } from "../lib/visual/spec.mjs";
import { formatAsk } from "../lib/prepare.mjs";
import { runCommand, toolList } from "../lib/commands/index.mjs";
import { openProject } from "../lib/project.mjs";
import { outcomeEvidence } from "../lib/task-fields.mjs";
import { scratchDir } from "./helpers.mjs";

const range = {base:"a".repeat(40),head:"b".repeat(40),baseRef:"old",headRef:"new"};
const element = {role:"textbox",name:"Draft",x:.1,y:.3,w:.5,h:.2};
const source = elements => ({
  title:"Publish",summary:["Publish up to 80 words"],tasks:[{
    id:"editor",title:"Draft",steps:["Save"],beforeText:"blocked",afterText:"saved",expected:"Draft saved",
    evidence:[{id:"phone",viewport:"375x812",theme:"light",fixture:"sample",state:"new",label:"Compose",
      before:{image:"screen.png"},after:{image:"screen.png",elements}}],
  }],
});
const point = {op:"mark",task:"editor",evidence:"phone",side:"after",x:.25,y:.4,text:"The counter blocks the draft."};

async function fixture(t) {
  const dir=await scratchDir(t);
  const home=join(dir,"home");
  mkdirSync(home);
  const project=openProject(dir,home);
  const roots=createRoots({home});
  writeFileSync(join(dir,"screen.png"),Buffer.from("89504e470d0a1a0a0000000d49484452","hex"));
  let store=createStore({home,roots});
  t.after(()=>store.close());
  function open(raw,revision=range) {
    return store.create({project,mode:"visual",spec:normalizeVisual(raw,revision),specFile:join(dir,"visual.json")});
  }
  function restart() {
    store.close();
    return store=createStore({home,roots});
  }
  return {dir,home,project,store,open,restart};
}

test("a point stores only declared role, label, viewport and bounds, ambiguous marks stay coordinates",async t=>{
  const {store,open,project}=await fixture(t);
  const raw=source([element,{...element,name:"Caption",x:.4,y:.4,w:.4,h:.2}]);
  const r=open(raw);
  const mark=store.changeVisual(r,{...point,element:{value:"never"},input:"never"}).visual.marks[0];
  assert.deepEqual(mark.element,element);
  assert.equal(mark.viewport,"375x812");
  assert.doesNotMatch(JSON.stringify(mark),/never/);
  assert.equal(store.changeVisual(r,{...point,x:.48,y:.45}).visual.marks.at(-1).element,undefined);
  assert.equal(store.changeVisual(r,{...point,x:.1,y:.34,w:.8,h:.1}).visual.marks.at(-1).element,undefined);
  for (const bad of [{value:"private text"},{url:"https://x/?name=test"},{h:1.1},{x:1},{role:""},{text:"private text"}])
    assert.throws(()=>normalizeVisual(source([{...element,...bad}]),range),/element/i);
  const before = readdirSync(join(project.dataDir,"rounds"));
  await assert.rejects(runCommand("visual",{project:project.root,spec:source([{...element,value:"private text"}])},{project,cli:false}),/element/i);
  assert.deepEqual(readdirSync(join(project.dataDir,"rounds")),before);
});

test("only an explicit synthetic recheck reaches wait, and only the owner confirms the result for this build",async t=>{
  const fx=await fixture(t);
  let s=fx.store, r=fx.open(source([element]));
  const mark=s.changeVisual(r,point).visual.marks[0];
  const body={op:"recheck",ref:mark.id,sample:{unit:"words",count:81}};
  assert.equal(r.state.outbox.length,0);
  for (const sample of [{unit:"words",count:0},{unit:"words",count:5,text:"private text"},{unit:"characters",count:2e7}])
    assert.throws(()=>s.changeVisual(r,{...body,sample}),/synthetic|sample/);
  s.changeVisual(r,body);
  assert.throws(()=>s.changeVisual(r,body),/pending|already/);
  const next=await s.next(r,{waiter:"w",events:true});
  assert.equal(next.kind,"ask");
  const {ask}=next.payload;
  assert.equal(ask.recheck.ref,mark.id);
  assert.deepEqual(ask.recheck.sample,body.sample);
  assert.match(formatAsk(next.payload),/81 words/);
  assert.match(formatAsk(next.payload),new RegExp(range.head));
  assert.match(formatAsk(next.payload),/textbox/);
  s.ack(r,next.seq,"w");
  const reply={qid:"editor",askId:ask.id,text:"Draft saved on word 81.",recheck:{build:range.head,verdict:"pass",check:"draft-boundary"}};
  assert.throws(()=>s.explain(r,{...reply,recheck:{...reply.recheck,build:range.base}}),/build/);
  assert.throws(()=>s.explain(r,{...reply,recheck:undefined}),/recheck/);
  s.explain(r,reply);
  s=fx.restart();
  r=s.get(r.id);
  const report=r.state.visual.marks[0].recheck;
  assert.equal(report.result.build,range.head);
  assert.equal(report.confirmed,false);
  assert.throws(()=>s.finish(r,{verdict:"approve"}),/recheck/i);
  assert.throws(()=>s.changeVisual(r,{op:"verify",ref:mark.id,askId:"a-stale-id",value:true}),/recheck/);
  s.changeVisual(r,{op:"verify",ref:mark.id,askId:ask.id,value:true});
  const result=s.finish(r,{verdict:"approve"});
  assert.equal(result.marks[0].recheck.confirmed,true);
  assert.match(result.digest,/81 words/);
  assert.match(result.digest,/draft-boundary/);
  assert.doesNotMatch(readFileSync(join(r.dir,"events.jsonl"),"utf8"),/private text/);
  assert.ok(toolList().find(tool=>tool.name==="explain").inputSchema.properties.recheck);
});

test("an inconclusive recheck cannot pass, its replacement is tied to a new build",async t=>{
  const {open,store:s}=await fixture(t);
  const r=open(source([element]));
  const ref=s.changeVisual(r,point).visual.marks[0].id;
  s.changeVisual(r,{op:"recheck",ref,sample:{unit:"empty"}});
  const {id:askId}=(await s.next(r,{waiter:"w",events:true})).payload.ask;
  s.explain(r,{qid:"editor",askId,text:"Need the viewport",recheck:{build:range.head,verdict:"inconclusive",check:"empty field"}});
  assert.throws(()=>s.changeVisual(r,{op:"verify",ref,askId,value:true}),/pass|recheck/);
  s.finish(r,{verdict:"return"});
  const newer = {...range,head:"c".repeat(40)};
  const reply={ref,task:"editor",text:"Retested",evidence:"phone",recheck:{build:range.head,verdict:"pass",check:"empty field"}};
  const retry=reply=>open({...source([element]),previous:r.id,replies:[reply]},newer);
  assert.throws(()=>retry(reply),/build/);
  const next=retry({...reply,recheck:{...reply.recheck,build:newer.head}});
  assert.equal(next.spec.replies[0].original.recheck.sample.unit,"empty");
  assert.throws(()=>s.finish(next,{verdict:"approve"}),/Recheck/);
  s.changeVisual(next,{op:"resolve",ref,value:"fixed"});
  assert.equal(s.finish(next,{verdict:"approve"}).replies[0].recheck.build,newer.head);
});

test("an unresolved recheck only keeps its own visual target open", () => {
  const spec = { range, replies: [{ ref: "prior", task: "editor" }], outcomes: [
    { decision: "1-123abc/editor", target: "editor", result: "Draft saved", status: "met", check: "Save", version: range.head },
    { decision: "1-123abc/counter", target: "counter", result: "Count displayed", status: "met", check: "Read count", version: range.head },
  ] };
  const visual = { checks: { editor: true, counter: true }, resolutions: {}, marks: [] };
  const statuses = () => outcomeEvidence(spec, { visual }).map(outcome => outcome.status);
  assert.deepEqual(statuses(), ["open", "met"]);
  visual.resolutions.prior = "fixed";
  assert.deepEqual(statuses(), ["met", "met"]);
  visual.marks = [{ task: "editor", recheck: { confirmed: false, result: { verdict: "pass", build: range.head } } }];
  assert.deepEqual(statuses(), ["open", "met"]);
  visual.marks[0].recheck.confirmed = true;
  assert.deepEqual(statuses(), ["met", "met"]);
});

test("sample units agree with the number in the forecast, dialog and agent request", async () => {
  const { default: ru } = await import("../ui/js/lang/ru.js");
  const { default: en } = await import("../ui/js/lang/en.js");
  for (const [n, unit, max] of [[81,"слово","слова"],[2,"слова","слов"],[11,"слов","слов"]]) {
    assert.equal(ru["plan.unit"](n, "слов"), unit);
    assert.ok(ru["plan.limit"](n, unit).includes("До " + n + " " + max + " включительно"));
    assert.equal(ru["va.retry.words"](n), unit);
  }
  assert.equal(en["va.retry.words"](1), "word");
  assert.equal(en["va.retry.characters"](1), "character");
  const prompt = formatAsk({ round:"1-abcdef", ask:{ id:"ask",question:"editor",title:"Draft",text:"Look here",
    recheck: { ref:"a",build:range.head,sample:{unit:"words",count:1},evidence:"screen",side:"after",x:.5,y:.5 } } });
  assert.match(prompt, /Generate 1 word locally/);
});

test("the agent gets the point, area or video time even when the capture has no element hint", () => {
  const message = where => formatAsk({ round:"1-abcdef", ask:{ id:"ask",question:"editor",title:"Draft",text:"Look here",
    recheck: { ref:"a",build:range.head,sample:{unit:"empty"},evidence:"screen",side:"after",viewport:"375x812", ...where } } });
  assert.match(message({x:.21,y:.75}), /x=0\.21.*y=0\.75/);
  assert.match(message({x:0,y:.75,w:.62,h:.13}), /x=0.*y=0\.75.*w=0\.62.*h=0\.13/);
  assert.match(message({x:.3,y:.4,element}), /textbox.*Draft.*x=0.1.*y=0.3.*w=0.5.*h=0.2/);
  assert.match(message({time:0}), /0 seconds/);
  assert.match(message({time:1.75}), /1\.75 seconds/);
});

test("a change of decision can still be returned with the original visual mark",async t=>{
  const { project, store, open } = await fixture(t);
  const task = "Expected limits";
  function answer(text, amends) {
    const { spec } = normalizeSpec({task,title:"Limits",questions:[
      {id:"limit",title:"Maximum words",type:"text",...(amends && {amends})},
    ]});
    const r = store.create({project,spec});
    const result = store.finish(r,{answers:{limit:{text}}});
    appendJournal(project.dataDir,r,result);
    return r.id+"/limit";
  }
  const decision = answer("60");
  const input = { ...source([element]), task, outcomes:[
    { decision, status:"met", result:"60 words", check:"Counter", version:range.head, target:"editor" },
  ]};
  const r = open(input);
  store.changeVisual(r,point);
  answer("80", decision);
  assert.throws(()=>store.finish(r,{verdict:"approve"}), /current|changed/);
  const result = store.finish(r,{verdict:"return",note:"Use 80 instead."});
  assert.equal(result.marks[0].text, point.text);
  assert.deepEqual(result.outdatedDecisions,[decision]);
  appendJournal(project.dataDir,r,result);
  assert.deepEqual(findDecision(project,r.id).outcomes,[]);
  const item = await store.next(r,{waiter:"w",events:true});
  assert.equal(item.kind,"final");
  assert.match(item.payload.digest,/decisions changed/);
  assert.match(item.payload.digest,/Use 80 instead/);
});
