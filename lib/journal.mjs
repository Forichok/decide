// journal.mjs — the project's decision log: one JSON line per answered round,
// so later rounds (and later sessions) can see what was already decided. A
// decision that no longer holds gets a "supersede" line instead of an edit:
// the file only grows, and reading it folds those lines into the entries. Reading also takes in the
// journals of a project's legacy dirs (2.x data dirs of the same repository); writing never goes there.

import { appendFileSync, closeSync, existsSync, fstatSync, openSync, readFileSync, readSync } from "node:fs";
import { join } from "node:path";
import { editText, planHeading } from "../ui/js/record-text.js";
import { answerText, decided } from "../ui/js/logic.js";
import { readReceipt } from "./receipt.mjs";
import { outcomeEvidence } from "./task-fields.mjs";
import { JOURNAL_FORMAT, migrateEntry } from "./migrate.mjs";
import { answerText as cardAnswer } from "./swipe.mjs";

export const journalPath = (dataDir) => join(dataDir, "journal.jsonl");

// A partially written last line must not swallow the recovered entry.
function writeLine(file, entry) {
  let prefix = "";
  if (existsSync(file)) {
    const fd = openSync(file, "r");
    try {
      const { size } = fstatSync(fd);
      const last = Buffer.alloc(1);
      if (size && readSync(fd, last, 0, 1, size - 1) && last[0] !== 10) prefix = "\n";
    } finally { closeSync(fd); }
  }
  appendFileSync(file, prefix + JSON.stringify(entry) + "\n", { mode: 0o600 });
}

// What reads take: a project ({ dataDir, legacyDirs }, as openProject returns it), or just a data dir.
const projectOf = (p) => (typeof p === "string" ? { dataDir: p, legacyDirs: [] } : p);

const oneLine = (text) => String(text).replace(/\s*\n\s*/g, " / ");

// One record per question (per answered card of a deck): a stable id, the title, and the answer as
// the agent read it in the tool result.
function recordsOf(round, result) {
  if (round.mode === "swipe") {
    return round.spec.cards
      .filter((c) => result.answers?.[c.id])
      .map((c) => {
        const a = result.answers[c.id];
        return {
          id: result.round + "/" + c.id, title: c.title,
          answer: oneLine(cardAnswer(c, { card: c.id, ...a, text: a.text ?? a.label })),
          ...(a.label && { value: a.label }),
          ...(a.side === "skip" && { flag: "skip" }),
        };
      });
  }
  // A question put off ("later") is a deferred decision: it keeps its revisit condition.
  return round.spec.questions.map((q) => {
    const r = result.answers?.[q.id];
    const deferred = r?.flag === "later" ? { deferred: true, ...(r.revisit ? { revisit: oneLine(r.revisit) } : {}) } : {};
    const complete = r && !r.auto && !result.dismissed && !result.importedFrom && !r.flag && decided(q, r);
    const replaces = q.amends || (q.type === "plan" && q.plan.previous ? q.plan.previous + "/" + q.id : "");
    let value;
    if (q.type === "plan" && complete && r.planAction === "revise") {
      value = r.edits.map(e => editText({ ...e, heading: planHeading(q.plan.text, e.start) })).join("\n");
    } else if (q.type === "text" && !r?.flag && !r?.other) value = r?.text;
    const flag = r?.flag || (round.spec.task && (!r || !decided(q, r)) ? "incomplete" : "");
    return {
      id: result.round + "/" + q.id, title: q.title, answer: r ? oneLine(answerText(q, r)) : "—",
      ...(flag && { flag }), ...(value && { value }), ...deferred,
      ...(q.type === "plan" && { plan: r?.planAction || "pending" }),
      ...(replaces && (complete ? { amends: replaces } : { proposed: replaces })),
      ...(r?.condition ? { condition: oneLine(r.condition) } : {}),
    };
  });
}

// The links a round declares, as the spec wrote them (resolved later, when the journal is read): a question's
// `dependsOn`, and the `showIf` rules, where the question asked about is what the later one hangs on.
// ref is a record id ("round/q"), a question id of this round, or a round id.
export function edgesOf(round) {
  if (round.mode === "swipe") {
    return round.spec.cards.filter((c) => c.from).map((c) => ({ from: c.from, to: c.id, kind: "dependsOn" }));
  }
  const out = [];
  for (const q of round.spec.questions) {
    for (const ref of q.dependsOn || []) out.push({ from: ref, to: q.id, kind: "dependsOn" });
    for (const c of q.showIf || []) if (c.q) out.push({ from: c.q, to: q.id, kind: "rule" });
  }
  return out;
}

// Only ever to the project's own data dir, never to a legacy one.
export function appendJournal(dataDir, round, result) {
  if (!dataDir || result.cancelled) return;
  const acceptance = ["visual","review"].includes(round.mode);
  if (acceptance && !round.spec.task) return;
  const entry = {
    at: result.submittedAt,
    round: result.round,
    title: result.title,
    mode: acceptance || round.mode === "swipe" ? round.mode : "questions",
    ...(round.spec.task && { task: round.spec.task }),
    project: round.project || undefined,
    source: result.source || undefined,
    spec: round.specFile || undefined,
    answers: round.outPath,
    questions: acceptance ? [] : (round.mode === "swipe" ? round.spec.cards.filter((c) => result.answers?.[c.id]) : round.spec.questions).map((q) => q.title),
    // Keep source, diff, private comments and captures on the original review surface.
    digest: acceptance ? String(result.verdict || "") : result.digest || "",
    ...(round.mode === "review" && result.range?.workingTree && { workingTree: true }),
    ...(acceptance && { verdict: result.verdict, outcomes: outcomeEvidence(round.spec, {
      snapshot: round.mode === "review" ? result.range : null, newer: result.range?.newer, visual: round.visual,
    }).filter(row => !result.outdatedDecisions?.includes(row.decision)) }),
    format: JOURNAL_FORMAT,
    records: acceptance ? [] : recordsOf(round, result),
    ...(!acceptance && edgesOf(round).length ? { edges: edgesOf(round) } : {}),
  };
  writeLine(journalPath(dataDir), entry);
}

// Marks an earlier round's decision as no longer holding; by: the round that replaced it, if any.
// The decision may live in a legacy dir; the line is written to the project's own.
export function supersedeJournal(project, { round, by = "", reason = "" }) {
  project = projectOf(project);
  const all = readAll(project);
  const target = all.find((e) => e.round === round);
  if (!target) throw Object.assign(new Error(`no decision with round id "${round}" in this project's journal`), { user: true });
  if (by && by === round) throw Object.assign(new Error("a round can't supersede itself"), { user: true });
  if (by && !all.some((e) => e.round === by)) throw Object.assign(new Error(`no decision with round id "${by}" in this project's journal`), { user: true });
  const line = { type: "supersede", round, by: by || undefined, reason: String(reason || "").trim().slice(0, 1000) || undefined, at: new Date().toISOString() };
  writeLine(journalPath(project.dataDir), line);
  return { ...target, superseded: { by: line.by, reason: line.reason, at: line.at } };
}

// The entries and supersede lines of one directory, in file order. A line that does not parse is skipped.
function readDir(dir) {
  const file = journalPath(dir);
  const entries = [];
  const marks = [];
  if (!existsSync(file)) return { entries, marks };
  for (const line of readFileSync(file, "utf8").split("\n")) {
    if (!line.trim()) continue;
    let item;
    try {
      item = JSON.parse(line);
    } catch {
      continue;
    }
    if (item?.type === "supersede") marks.push(item);
    else if (item && typeof item === "object") entries.push(migrateEntry(item));
  }
  return { entries, marks };
}

// Every decision, oldest first, with supersede lines folded in. The project's own journal and each legacy
// dir's are read; a round id found in several is kept once, from the project's own dir first.
function readAll(project) {
  const dirs = [project.dataDir, ...(project.legacyDirs || [])];
  const read = dirs.map(readDir);
  const seen = new Set();
  let entries = [];
  const byRound = new Map();
  for (const { entries: es } of read) {
    for (const e of es) {
      if (dirs.length > 1 && seen.has(e.round)) continue;
      seen.add(e.round);
      entries.push(e);
      byRound.set(e.round, e);
    }
  }
  // The earlier journals come first when the lines are folded, the project's own last: its word is the latest.
  for (const { marks } of [...read].reverse()) {
    for (const m of marks) {
      const e = byRound.get(m.round);
      if (e) e.superseded = { by: m.by, reason: m.reason, at: m.at };
    }
  }
  if (dirs.length > 1) entries = entries.map((e, i) => ({ e, i })).sort((a, b) => String(a.e.at).localeCompare(String(b.e.at)) || a.i - b.i).map((x) => x.e);
  // The new answer and the pointer to the old one share a single journal
  // line. A crash can never revoke an answer without saving its replacement.
  const records = new Map();
  for (const entry of entries) {
    for (const record of entry.records || []) {
      if (!record?.id) continue;
      const prior = records.get(record.amends);
      if (prior && prior.task === entry.task && !prior.record.superseded) {
        prior.record.superseded = { by: record.id, at: entry.at };
      }
      records.set(record.id, { record, task: entry.task });
    }
  }
  return entries;
}

// One decision by round id, however old.
export const findDecision = (project, round) => readAll(projectOf(project)).find((e) => e.round === round) || null;

// Hide only the retired answers when a round still has active siblings.
// Rebuild its digest too, otherwise search and overlap hints leak the old value.
function selectRecords(entry, status) {
  if (status === "all" || entry.superseded) return status === "live" ? null : entry;
  if (!entry.records?.some(r => r?.superseded || r?.proposed)) return status === "superseded" ? null : entry;
  const records = entry.records.filter(r => !r?.proposed && Boolean(r?.superseded) === (status === "superseded"));
  return records.length ? {
    ...entry, records, questions: records.map(r => r.title),
    digest: records.map(r => "[" + r.id + "] " + r.title + " → " + r.answer).join("\n"),
  } : null;
}

export function readJournal(project, { limit = 20, query = "", status = "all", mode = "", task = "", receipts = false } = {}) {
  const needle = String(query).trim().toLowerCase();
  const out = [];
  const entries = readAll(projectOf(project)).reverse();
  const names = new Map();
  if (receipts) for (const source of entries) {
    for (const row of source.records || []) {
      if (row.id) names.set(row.id, { task: source.task, title: row.title });
    }
  }
  for (const source of entries) {
    if (task && source.task !== task) continue;
    if (mode && (source.mode || "questions") !== mode) continue;
    const entry = selectRecords(source, status);
    if (!entry) continue;
    if (needle) {
      const results = (entry.outcomes || []).map(o => [o.decision, o.result, o.check].join(" "));
      if (![entry.title, entry.task, ...(entry.questions || []), entry.digest, ...results].join("\n").toLowerCase().includes(needle)) continue;
    }
    if (receipts && /^[\da-z]+-[\da-f]{6}$/.test(entry.round)) {
      if (entry.outcomes?.length) entry.outcomes = entry.outcomes.map(outcome => {
        const original = names.get(outcome.decision);
        return original && original.task === entry.task ? { ...outcome, title: original.title } : outcome;
      });
      const receipt = readReceipt(join(projectOf(project).dataDir, "rounds", entry.round));
      if (receipt) entry.receipt = receipt;
    }
    out.push(entry);
    if (out.length >= limit) break;
  }
  return out;
}

export function formatJournal(entries) {
  if (!entries.length) return "No decisions recorded for this project yet.";
  return entries.map(e => {
    const changes = (e.records || []).filter(r => r.superseded || r.proposed).map(r =>
      r.superseded ? "[" + r.id + "] Superseded by " + r.superseded.by + "." : "[" + r.id + "] No change to " + r.proposed + ".");
    const title = "## " + e.title + " — " + e.at + " · round " + e.round + supersededLine(e);
    return [title, ...changes, e.digest || "(no answers)"].join("\n");
  }).join("\n\n");
}

// ---- deferred decisions: questions the user put off with "Later"

// Every deferred question of a decision that still holds, newest first: {id, round, qid, title, revisit, at, entry}.
export function deferredDecisions(project, { limit = 50, task } = {}) {
  const out = [];
  for (const entry of readJournal(project, { limit: Infinity, status: "live", task })) {
    for (const r of entry.records || []) {
      if (!r?.deferred) continue;
      out.push({ id: r.id, round: entry.round, qid: String(r.id || "").split("/").slice(1).join("/"), title: r.title, revisit: r.revisit || "", at: entry.at, entry });
      if (out.length >= limit) return out;
    }
  }
  return out;
}

const deferredLine = (d) => `- [${d.id}] ${d.title}${d.revisit ? ` — revisit when: ${d.revisit}` : ""} (round ${d.round} «${d.entry.title}», ${String(d.at).slice(0, 10)})`;

export function formatDeferred(list, heading = "Deferred decisions (the user said «later»; nothing reminds you of them):") {
  return list.length ? [heading, ...list.map(deferredLine)].join("\n") : "";
}

// Deferred decisions that touch a new round: the same question id, or two shared topic words (half of the
// shorter text's), as overlaps judges live decisions. questions: [{id, title}].
export function deferredOverlaps(project, questions, { limit = 5, task } = {}) {
  const hits = [];
  for (const d of deferredDecisions(project, { limit: 500, task })) {
    const b = topicWords(d.title);
    const touches = questions.some((q) => {
      if (q.id && q.id === d.qid && !/^q\d+$/.test(q.id)) return true; // q1, q2…: default ids say nothing
      const a = topicWords(q.title);
      const shared = [...a].filter((w) => b.has(w)).length;
      return shared >= 2 && shared / Math.min(a.size, b.size) >= 0.5;
    });
    if (touches) hits.push(d);
    if (hits.length >= limit) break;
  }
  return hits;
}

const supersededLine = (e) =>
  e.superseded ? `\n_Superseded${e.superseded.by ? ` by round ${e.superseded.by}` : ""}${e.superseded.reason ? `: ${e.superseded.reason}` : ""}. It no longer holds._` : "";

// ---- overlap: is a new question about something a live decision already settled?

const STOP = new Set(
  "about above after again also another any are because been before being both but can could does doing down each every from have having here into its just like make many more most much must need only other over same should some such than that their them then there these they this those through under very want were what when where which while will with would your this that should дать для его если есть или как какой когда кто мы над нас нет нужно она они оно при про раз так также там тем то только чем что чтобы эта эти это этот".split(
    " ",
  ),
);

// Words of four letters or more, cut to six: rough stemming that also catches Russian endings.
export function topicWords(text) {
  const words = String(text || "")
    .toLowerCase()
    .match(/[\p{L}\p{N}]{4,}/gu);
  return new Set((words || []).filter((w) => !STOP.has(w)).map((w) => w.slice(0, 6)));
}

// An index of the live decisions: for each question its words, and for each word the questions that have it.
// Built once per call from the journal; a text then looks only at the questions that share a word with it.
export function overlapIndex(project, task) {
  const live = readJournal(project, { limit: 500, status: "live", task });
  const items = [];
  const byWord = new Map();
  for (const entry of live) {
    const ids = new Map((entry.records || []).map((r) => [r.title, String(r.id || "").split("/").pop()]));
    for (const question of entry.questions || []) {
      const words = topicWords(question);
      const item = { entry, question, words, n: items.length, qid: ids.get(question) || "" };
      items.push(item);
      for (const w of words) {
        const list = byWord.get(w);
        if (list) list.push(item);
        else byWord.set(w, [item]);
      }
    }
  }
  return { items, byWord };
}

// Live decisions whose questions share most of their words with one of these texts. A text may be { id, text }:
// the same question id as the earlier one lowers the bar a little.
export function overlaps(project, texts, { limit = 5, task, index = overlapIndex(project, task) } = {}) {
  const hits = [];
  const questionsByRound = new Map();
  // A positive number only needs a prefix. Let slice handle other limits and coercion.
  const stopAt = typeof limit === "number" && limit >= 1 ? Math.trunc(limit) : Infinity;
  for (const raw of texts) {
    const text = typeof raw === "string" ? raw : raw.text;
    const id = typeof raw === "string" ? "" : String(raw.id || "");
    const a = topicWords(text);
    if (a.size < 2) continue;
    const counts = new Map();
    for (const w of a) for (const item of index.byWord.get(w) || []) counts.set(item, (counts.get(item) || 0) + 1);
    const seen = new Set();
    for (const [item, shared] of [...counts].sort((x, y) => x[0].n - y[0].n)) {
      const need = id && item.qid === id ? 0.34 : 0.5;
      if (shared < 2 || shared / Math.min(a.size, item.words.size) < need) continue;
      const { entry, question } = item;
      const round = entry.round;
      if (seen.has(round)) continue;
      // The first match claims its round for this text, even if an earlier text already found it.
      seen.add(round);
      let questions = questionsByRound.get(round);
      if (!questions) {
        questions = new Set();
        questionsByRound.set(round, questions);
      }
      if (questions.has(question)) continue;
      questions.add(question);
      hits.push({ text, entry, question });
      if (hits.length === stopAt) return hits;
    }
  }
  return hits.slice(0, limit);
}

export function formatOverlaps(hits) {
  if (!hits.length) return "";
  const lines = hits.map(({ text, entry, question }) => {
    const line = (entry.digest || "").split("\n").find((l) => l.includes(question)) || "";
    return `- «${text}» looks like «${question}», decided in round ${entry.round} «${entry.title}» (${entry.at.slice(0, 10)})${line ? `:\n  ${line.trim()}` : ""}`;
  });
  return [
    "Careful: this may contradict decisions that still hold:",
    ...lines,
    "Reuse an earlier answer if it still applies. For a plan revision, set plan.previous to the earlier round ID and keep the task and question ID. For one other decision, ask a text question with amends set to the exact earlier round/question ID. Use supersede only when the entire round no longer holds.",
  ].join("\n");
}

// ---- the decision map: the records as nodes, and the edges from dependsOn, rules and supersede.

// entries: journal entries (superseded folded in). A ref is resolved in this order: a record id, a question of the
// same round, a round id (its first record), any record whose question id matches. What resolves to nothing is dropped.
// Above `max` nodes the map shows the neighbourhood of `round` (one step each way), or, with no round, the newest
// `max` records; `trimmed` says so.
export function buildGraph(entries, { round = "", max = 40 } = {}) {
  const sorted = entries.slice().sort((a, b) => String(a.at).localeCompare(String(b.at)));
  const nodes = new Map();
  const firstOf = new Map();
  for (const e of sorted) {
    for (const r of e.records || []) {
      nodes.set(r.id, { id: r.id, title: r.title, round: e.round, at: e.at, superseded: Boolean(e.superseded || r.superseded), flag: r.flag });
      if (!firstOf.has(e.round)) firstOf.set(e.round, r.id);
    }
  }
  const resolve = (ref, entry) => {
    if (nodes.has(ref)) return ref;
    if (nodes.has(`${entry.round}/${ref}`)) return `${entry.round}/${ref}`;
    if (firstOf.has(ref)) return firstOf.get(ref);
    for (const id of [...nodes.keys()].reverse()) if (id.endsWith(`/${ref}`)) return id;
    return null;
  };
  const edges = [];
  const seen = new Set();
  const add = (from, to, kind) => {
    if (!from || !to || from === to) return;
    const key = `${from}>${to}>${kind}`;
    if (seen.has(key)) return;
    seen.add(key);
    edges.push({ from, to, kind });
  };
  for (const e of sorted) {
    for (const ed of e.edges || []) add(resolve(ed.from, e), resolve(ed.to, e), ed.kind);
    for (const r of e.records || []) if (r.superseded?.by) add(r.superseded.by, r.id, "supersede");
    if (e.superseded?.by) add(firstOf.get(e.superseded.by), firstOf.get(e.round), "supersede");
  }
  let keep = [...nodes.keys()];
  let trimmed = null;
  if (keep.length > max) {
    if (round && firstOf.has(round)) {
      const own = new Set([...nodes.values()].filter((n) => n.round === round).map((n) => n.id));
      const near = new Set(own);
      for (const ed of edges) {
        if (own.has(ed.from)) near.add(ed.to);
        if (own.has(ed.to)) near.add(ed.from);
      }
      keep = [...near].slice(0, max);
      trimmed = { round };
    } else {
      keep = keep.slice(-max);
      trimmed = { newest: max };
    }
  }
  const set = new Set(keep);
  return { nodes: keep.map((id) => nodes.get(id)), edges: edges.filter((ed) => set.has(ed.from) && set.has(ed.to)), total: nodes.size, trimmed };
}

const label = (s) => String(s).replace(/["\n\r\[\]{}()<>|#;`]/g, " ").replace(/\s+/g, " ").trim().slice(0, 48) || "—";

// The graph as a Mermaid flowchart: superseded nodes are dashed, a supersede edge is dotted, a rule edge is labelled.
export function graphMermaid(graph, lang = "en") {
  if (!graph.nodes.length) return "";
  const replaces = lang === "ru" ? "-. заменяет .->" : "-. supersedes .->";
  const condition = lang === "ru" ? "-- если -->" : "-- if -->";
  const ids = new Map(graph.nodes.map((n, i) => [n.id, `n${i}`]));
  // Small graphs read left to right. A big one goes top down, so chains grow tall (the page scrolls) instead of
  // wide (the drawing would be scaled down to fit the page): decisions with no link are stacked in columns of eight.
  const big = graph.nodes.length > 8;
  const lines = [big ? "flowchart TD" : "flowchart LR"];
  for (const n of graph.nodes) lines.push(`  ${ids.get(n.id)}["${label(n.title)}"]${n.superseded ? ":::old" : ""}`);
  for (const ed of graph.edges) {
    const arrow = ed.kind === "supersede" ? replaces : ed.kind === "rule" ? condition : "-->";
    lines.push(`  ${ids.get(ed.from)} ${arrow} ${ids.get(ed.to)}`);
  }
  if (big) {
    const linked = new Set(graph.edges.flatMap((ed) => [ed.from, ed.to]));
    const loose = graph.nodes.filter((n) => !linked.has(n.id)).map((n) => ids.get(n.id));
    for (let i = 0; i < loose.length; i += 8) {
      const col = loose.slice(i, i + 8);
      if (col.length > 1) lines.push(`  ${col.join(" ~~~ ")}`);
    }
  }
  lines.push("  classDef old stroke-dasharray: 4 3,opacity:0.6");
  return lines.join("\n");
}
