// Real installations, servers and CLI calls, each confined to a scratch home.
// The host can replace the plugin directory before a new agent starts.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { cpSync, existsSync, mkdirSync, readFileSync, renameSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { once } from "node:events";
import { createInterface } from "node:readline";
import { setTimeout as pause } from "node:timers/promises";
import test from "node:test";
import { asAgent, asPage, enginePath, envOf, exitOf, homeOf, pluginDir, runEngine, scratchDir, spawnServer } from "./helpers.mjs";
import { ensureServer } from "../lib/client.mjs";
import { readInfo } from "../lib/home.mjs";
import { VERSION } from "../lib/server.mjs";
import { PROTOCOL } from "../lib/protocol.mjs";
import { normalizeDeck } from "../lib/swipe.mjs";

delete process.env.DECIDE_PORT;
process.env.DECIDE_NOTIFY = "0";

function installation(dir, version) {
  const root = join(dir, version);
  mkdirSync(root);
  for (const name of ["lib", "ui", "decide.mjs", "mcp.mjs", "package.json"]) {
    cpSync(join(pluginDir, name), join(root, name), { recursive: true });
  }
  const server = join(root, "lib", "server.mjs");
  const source = readFileSync(server, "utf8");
  writeFileSync(server, source.replace(JSON.stringify(VERSION), JSON.stringify(version)));
  return root;
}

const base = (port) => "http://127.0.0.1:" + port;
const post = (port, route, body, headers = asPage(port)) =>
  fetch(base(port) + route, { method: "POST", headers, body: JSON.stringify(body) });

async function firstChoice(port, dir) {
  const { deck } = normalizeDeck({
    title: "Focus timer", goal: "Pick the intervals", batch: 2,
    cards: [
      { id: "work", title: "Work for how long?", left: "15 min", right: "25 min" },
      { id: "rest", title: "Break for how long?", left: "5 min", right: "10 min" },
    ],
  });
  const result = await post(port, "/api/rounds", { project: dir, spec: deck, mode: "swipe", open: false, live: true }, asAgent(port));
  assert.equal(result.status, 200);
  const { id } = await result.json();
  assert.equal((await post(port, "/api/rounds/" + id + "/swipe", { card: "work", side: "right" })).status, 200);
  return id;
}

async function open(t, dir, id) {
  const { child, output } = runEngine(t, dir, ["open", id]);
  assert.equal(await exitOf(child), 0, output.stderr);
  return readInfo(homeOf(dir));
}

test("a new CLI takes over from the previous patch, keeping the URL and the saved Swipe answer", async (t) => {
  const dir = await scratchDir(t);
  const root = installation(dir, "3.5.1");
  const old = await spawnServer(t, homeOf(dir), { engine: join(root, "decide.mjs") });
  assert.equal(old.exited, null, old.output.stderr);
  assert.equal(readInfo(homeOf(dir)).version, "3.5.1");
  const id = await firstChoice(old.port, dir);
  renameSync(root, root + "-removed");
  const fresh = await open(t, dir, id);
  assert.equal(fresh.version, VERSION);
  assert.notEqual(fresh.pid, old.pid);
  assert.equal(fresh.port, old.port);
  assert.equal(await exitOf(old.child), 0);
  assert.equal((await fetch(base(old.port) + "/")).status, 200);
  const round = await (await fetch(base(old.port) + "/api/rounds/" + id)).json();
  assert.equal(round.swipe.answers.work.side, "right");
  assert.equal((await post(old.port, "/api/rounds/" + id + "/swipe", { card: "rest", side: "left" })).status, 200);
  assert.equal((await open(t, dir, id)).pid, fresh.pid, "a second command keeps the new server");
});

test("between cache removal and the new client, the exact UI and its policies still load", async (t) => {
  const dir = await scratchDir(t);
  const root = installation(dir, VERSION);
  const server = await spawnServer(t, homeOf(dir), { engine: join(root, "decide.mjs") });
  assert.equal(server.exited, null, server.output.stderr);
  renameSync(root, root + "-removed");
  for (const path of ["/", "/ui/js/logic.js", "/ui/css/question.css", "/manifest.webmanifest", "/sw.js", "/ui/vendor/mermaid-frame.html"]) {
    const res = await fetch(base(server.port) + path);
    assert.equal(res.status, 200, path);
    if (path === "/") assert.equal(res.headers.get("x-frame-options"), "DENY");
    if (path.endsWith("html")) assert.match(res.headers.get("content-security-policy"), /nonce-/);
    if (path === "/sw.js") assert.equal(res.headers.get("service-worker-allowed"), "/");
    assert.ok((await res.text()).length > 100, path);
  }
  assert.equal((await fetch(base(server.port) + "/ui/%2e%2e%2fpackage.json")).status, 400, "encoded traversal is a malformed route");
  for (const path of ["/ui/JS/logic.js", "/ui/.secrets"]) {
    assert.equal((await fetch(base(server.port) + path)).status, 404, path);
  }
});

test("the HTML export button still works for a diagram after the host removes the plugin", async (t) => {
  const dir = await scratchDir(t);
  const root = installation(dir, VERSION);
  const { port, exited, output } = await spawnServer(t, homeOf(dir), { engine: join(root, "decide.mjs") });
  assert.equal(exited, null, output.stderr);
  const spec = { title: "Flow", questions: [{ id: "q", title: "Next step?", mermaid: "flowchart LR\n  A --> B", options: [{ id: "a", label: "A" }, { id: "b", label: "B" }] }] };
  const result = await post(port, "/api/rounds", { project: dir, spec, open: false, live: true }, asAgent(port));
  assert.equal(result.status, 200);
  const { id } = await result.json();
  renameSync(root, root + "-removed");
  const res = await post(port, "/api/rounds/" + id + "/export", {});
  const exported = await res.json();
  assert.equal(res.status, 200, exported.error);
  const html = readFileSync(exported.file, "utf8");
  assert.ok(html.includes('id="decide-mermaid"'));
  assert.ok(html.includes("@decide/net.js"));
});

test("a session with an older release cannot downgrade a live server", async (t) => {
  const dir = await scratchDir(t);
  const newer = installation(dir, "3.50.10");
  const next = await spawnServer(t, homeOf(dir), { engine: join(newer, "decide.mjs") });
  assert.equal(next.exited, null, next.output.stderr);
  const id = await firstChoice(next.port, dir);
  assert.equal((await open(t, dir, id)).pid, next.pid);
  const same = { "x-decide-protocol": String(PROTOCOL) };
  for (const v of ["3.50.9", "3.50.10", "3.50.11-beta", "03.51.0", "bogus"]) {
    const denied = await post(next.port, "/api/handover", {}, asAgent(next.port, { ...same, "x-decide-version": v }));
    assert.equal(denied.status, 409, v);
  }
  const higher = { ...same, "x-decide-version": "3.50.11" };
  assert.equal((await post(next.port, "/api/handover", {}, asPage(next.port, higher))).status, 403);
  assert.equal((await post(next.port, "/api/handover", {}, asAgent(next.port, higher))).status, 200);
  assert.equal(await exitOf(next.child), 0);
});

function agent(t, dir, root = pluginDir) {
  const child = spawn(process.execPath, [join(root, "mcp.mjs")], { cwd: dir, env: envOf(dir) });
  t.after(() => child.kill());
  const messages = createInterface({ input: child.stdout });
  let n = 0;
  return async (method, params) => {
    const reply = once(messages, "line", { signal: AbortSignal.timeout(12000) });
    child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: ++n, method, params }) + "\n");
    return JSON.parse((await reply)[0]).result;
  };
}

test("MCP startup upgrades a running v4 server without starting a server in an unused home", async (t) => {
  const dir = await scratchDir(t);
  const home = homeOf(dir);
  const first = agent(t, dir);
  assert.equal((await first("initialize", {})).serverInfo.version, VERSION);
  await first("tools/list", {});
  assert.equal(existsSync(home), false);
  const root = installation(dir, "3.5.2");
  const protocol = join(root, "lib/protocol.mjs");
  writeFileSync(protocol, readFileSync(protocol, "utf8").replace(/export const PROTOCOL = \d+;/, "export const PROTOCOL = 4;"));
  const old = await spawnServer(t, home, { engine: join(root, "decide.mjs") });
  assert.equal(old.exited, null, old.output.stderr);
  assert.equal(readInfo(home).protocol, 4);
  const id = await firstChoice(old.port, dir);
  renameSync(root, root + "-removed");
  const second = agent(t, dir);
  assert.equal((await second("initialize", {})).serverInfo.version, VERSION);
  for (let n = 0; n < 180 && !(readInfo(home)?.protocol > 4); n++) await pause(40);
  assert.equal(readInfo(home)?.protocol, PROTOCOL);
  assert.notEqual(readInfo(home)?.pid, old.pid);
  assert.equal((await fetch(base(old.port) + "/api/rounds/" + id)).status, 200);
});

test("a partial installation cannot displace a usable server", async (t) => {
  const dir = await scratchDir(t);
  const older = installation(dir, "3.5.1");
  const live = await spawnServer(t, homeOf(dir), { engine: join(older, "decide.mjs") });
  assert.equal(live.exited, null, live.output.stderr);
  const root = installation(dir, VERSION);
  const main = join(root, "ui", "js", "main.js");
  renameSync(main, main + ".missing");
  const client = agent(t, dir, root);
  await client("initialize", {});
  await client("tools/call", { name: "history", arguments: { project: dir } });
  assert.equal(readInfo(homeOf(dir))?.pid, live.pid);
  assert.equal((await fetch(base(live.port) + "/ui/js/main.js")).status, 200);
});

test("a symlink cannot supply the page outside the UI snapshot", { skip: process.platform === "win32" }, async (t) => {
  const dir = await scratchDir(t);
  const root = installation(dir, VERSION);
  const index = join(root, "ui", "index.html");
  const other = join(dir, "unrelated.html");
  renameSync(index, other);
  symlinkSync(other, index);
  const { exited } = await spawnServer(t, homeOf(dir), { engine: join(root, "decide.mjs") });
  assert.ok(exited > 0, "a server missing its own page must fail to start");
  assert.equal(readInfo(homeOf(dir)), null);
});

test("handover preserves the current link even when the new client suggests a different port", async (t) => {
  const dir = await scratchDir(t);
  const home = homeOf(dir);
  const older = installation(dir, "3.5.1");
  const old = await spawnServer(t, home, { engine: join(older, "decide.mjs") });
  assert.equal(old.exited, null, old.output.stderr);
  const next = await ensureServer({ home, engine: enginePath, port: old.port === 45201 ? 45202 : 45201 });
  assert.notEqual(next.pid, old.pid);
  assert.equal(next.port, old.port);
});

test("a session whose package disappeared never starts an unusable server", async (t) => {
  const dir = await scratchDir(t);
  const root = installation(dir, VERSION);
  const client = agent(t, dir, root);
  await client("initialize", {});
  renameSync(root, root + "-removed");
  const spec = { title: "Colour", questions: [{ id: "q", title: "Which colour?", options: [{ id: "a", label: "Blue" }, { id: "b", label: "Green" }] }] };
  const result = await client("tools/call", { name: "ask", arguments: { project: dir, spec, open: false } });
  assert.equal(result.isError, true);
  assert.match(result.content[0].text, /restart|reload/i);
  assert.equal(readInfo(homeOf(dir)), null);
});
