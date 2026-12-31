import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, realpathSync } from "node:fs";
import { asPage, homeOf, scratchDir } from "./helpers.mjs";
import { startServer } from "../lib/server.mjs";
import { api, findServer } from "../lib/client.mjs";
import { prepareSpec, formatBatch } from "../lib/prepare.mjs";
import { runCommand, toolList } from "../lib/commands/index.mjs";
import { rowsFromState } from "../ui/js/inbox-logic.js";

delete process.env.DECIDE_PORT;
process.env.DECIDE_NOTIFY = "0";

test("the inbox gives the concrete blocked step priority, a live batch cannot authorize work or a result",async t=>{
  const dir=realpathSync(await scratchDir(t));
  const home=homeOf(dir);
  mkdirSync(home);
  let live,srv;
  const start=async()=>{
    await live?.stop();
    live=await startServer({home,embedded:true});
    srv=await findServer(home);
  };
  await start();
  t.after(()=>live.stop());
  const get=path=>api(srv,"/api/"+path);
  const post=(path,body)=>api(srv,"/api/"+path,{method:"POST",body});
  const create=async (title,extra={})=>{
    const {spec,errors}=await prepareSpec({title,task:"Field notes",live:true,questions:[
      {id:"q",title:"Limit",type:"text",...(extra.blockedStep ? {} : {stakes:"high"})},
    ],...extra},{specDir:dir,shots:false});
    assert.deepEqual(errors,[]);
    return (await post("rounds",{project:dir,spec,live:true,open:false})).id;
  };
  const old=await create("Theme");
  const blockedStep="Implement the publish button";
  const id=await create("Publishing",{blockedStep});
  assert.deepEqual((await get("inbox")).rounds.map(r=>r.id),[id,old]);
  assert.equal(rowsFromState(await get("state"))[0].blockedStep,blockedStep);
  const route="rounds/"+id;
  const input={text:"The draft still saves after 80 words.",version:"preview-4",check:"draft: 81 words"};
  const report=()=>post(route+"/report",input);
  await assert.rejects(report(),/final|pending|answered|brief/);
  const page=await fetch("http://127.0.0.1:"+live.port+"/api/"+route+"/report",{method:"POST",headers:asPage(live.port),body:JSON.stringify(input)});
  assert.equal(page.status,403);
  await post(route+"/submit",{answers:{q:{text:"80"}}});
  assert.equal((await get(route)).delivered,false);
  await start();
  assert.equal((await get(route)).delivered,false);
  await assert.rejects(report(),/collect|receiv|ack|wait/);
  const item=await get(route+"/next?waiter=test&events=1&timeout=200");
  assert.equal(item.kind,"final");
  assert.equal((await get(route)).delivered,false,"a network read is not an acknowledgement");
  await post(route+"/ack",{seq:item.seq,waiter:"test"});
  const collected=await get(route);
  assert.equal(collected.delivered,true);
  assert.equal(collected.report,undefined);
  assert.ok(toolList().find(c=>c.name==="report"));
  const result=await runCommand("report",{round:id,...input},{server:async()=>srv,cli:false,noticeProject:dir});
  assert.match(result.text,/recorded|saved/i);
  await start();
  const after=await get(route);
  assert.equal(after.delivered,true);
  assert.equal(after.report.text,input.text);
  assert.equal(after.report.check,input.check);
  assert.equal((await get("journal")).entries[0].receipt.report.version,input.version);
  assert.equal((await get("state")).history.find(x=>x.id===id).report.version,input.version);
  const history=await runCommand("history",{project:dir,task:"Field notes"},{project:{dataDir:after.dataDir},cli:false});
  assert.match(history.text,/Agent report.*preview-4.*draft: 81 words/);
  await report();
  const cancelled=await create("Cancel");
  await post("rounds/"+cancelled+"/cancel",{});
  await assert.rejects(post("rounds/"+cancelled+"/report",input),/answered|cancelled|final/);
});

test("a swipe or live batch updates only the brief, even if the deck is already marked done",()=>{
  for (const event of [{live:true,answers:{q:{text:"80"}}},{entries:[{side:"right"}],stats:{answered:1,left:0,total:1},done:true}])
    assert.match(formatBatch({round:"1-f1a2c3",digest:"80 words",batch:1,...event}),/do not start.*final/i);
});
