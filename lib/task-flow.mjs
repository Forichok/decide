// The page sees the owner's original choice. Only the result and the check
// come from the agent. This join never goes into spec.json or an offline export.
import { join } from "node:path";
import { readReceipt } from "./receipt.mjs";
import { readJournal } from "./journal.mjs";
import { isVisible } from "../ui/js/logic.js";
import { validPlanAnswer } from "../ui/js/types/plan.js";
import { taskFields, decisionId, outcomeEvidence } from "./task-fields.mjs";
import { previousResult } from "../ui/js/outcome-evidence.js";

function reject(message, status = 422) {
  throw Object.assign(new Error(message), { status });
}

function entriesFor(project, task) {
  return readJournal(project, { status: "live", task, limit: Infinity }).filter(e => e.task === task);
}

function decisionsOf(entries) {
  const rows = [];
  for (const entry of entries) {
    for (const record of entry.records || []) {
      if (!record?.id || record.proposed || !record.answer || record.answer === "—" || ["skip", "incomplete"].includes(record.flag)) continue;
      const { id, title, answer, flag, revisit, condition, value } = record;
      rows.push({ id, round: entry.round, title, answer, ...(record.plan && { plan: record.plan }), ...(flag && { flag }), ...(revisit && { revisit }),
        ...(condition && { condition }), ...(value && { value }) });
    }
  }
  return rows;
}

// Entries are newest first, so the first result for each decision wins.
function latestOutcomes(entries) {
  const results = new Map();
  for (const entry of entries) {
    for (const item of entry.outcomes || []) {
      if (!results.has(item.decision)) results.set(item.decision, item);
    }
  }
  return results;
}

// Resolving an answer by title or a bare question ID could join two tasks.
// Follow only explicit edges, through any earlier versions of both endpoints.
function dependents(project, task, rows, id) {
  const sources = readJournal(project, { task, limit: Infinity }).filter(e => e.task === task && !e.superseded);
  const next = new Map();
  for (const e of sources) for (const r of e.records || []) if (r.amends) next.set(r.amends, r.id);
  const resolve = (entry, ref) => {
    let key = decisionId(ref) ? ref : entry.round + "/" + ref;
    const visited = new Set();
    while (next.has(key) && !visited.has(key)) {
      visited.add(key);
      key = next.get(key);
    }
    return key;
  };
  const linked = new Set();
  for (const e of sources) {
    for (const edge of e.edges || []) {
      if (resolve(e, edge.from) === id) linked.add(resolve(e, edge.to));
    }
  }
  return rows.filter(r => r.id !== id && linked.has(r.id));
}

export function amendable(record) {
  return !!record?.answer && record.answer !== "—" && !record.proposed && !record.plan && (!record.flag || record.flag === "delegate") && !record.superseded;
}

export function revisionQuestion(project, id, lang) {
  if (!decisionId(id)) reject("Choose an answer from the journal.");
  const source = readJournal(project, { status: "live", limit: Infinity }).find(e => id.startsWith(e.round + "/"));
  const record = source?.records?.find(r => r.id === id);
  if (!amendable(record)) reject("This answer has changed. Open the current decision.", 409);
  return {
    ...(lang === "ru" && { lang }), ...(source.task && { task: source.task }),
    title: source.title,
    questions: [{ id: id.slice(source.round.length + 1), type: "text", mine: true, title: record.title, amends: record.id }],
  };
}

export const hasHistory = spec => Boolean(spec.task || spec.questions?.some(q => q.amends));

// The server is the sole source of earlier plan text. The agent can only name
// an answered round, never submit a comparison baseline on the owner's behalf.
function bindPlan(q, prior, project, task) {
  if (!prior || prior.dataDir !== project.dataDir || prior.mode !== "questions" ||
      prior.spec.task !== task || prior.status === "pending") reject("Use an answered plan in this project and task.", 409);
  const old = prior.spec.questions.find(item => item.id === q.id && item.type === "plan");
  const answer = prior.result?.answers?.[q.id];
  if (!old || !validPlanAnswer(old, answer)) reject("Previous plan needs an explicit decision.", 409);
  const ids = new Set(answer.edits.map(e => e.id));
  for (const reply of q.plan.replies || []) {
    if (!ids.delete(reply.id) || !["open", "deferred", "addressed"].includes(reply.status) || !reply.detail?.trim())
      reject("Reply once per edit ID from the previous plan.");
  }
  q.plan.base = { round: prior.id, text: old.plan.text, edits: structuredClone(answer.edits) };
}

// Check on open and again inside the synchronous final write, so an older tab
// can never replace an answer that has already changed in another round.
export function checkTask(project, spec, mode, { loadPrevious, returning = false } = {}) {
  const questions = mode === "questions" ? spec.questions || [] : [];
  const targets = mode === "review" ? spec.chapters : mode === "visual" ? spec.tasks : undefined;
  const fields = taskFields(spec, (_, key, message) => reject(key + ": " + message), targets);
  if (fields.task !== spec.task || fields.blockedStep !== spec.blockedStep) reject("Trim the task name and blocked step.");
  const changes = new Set();
  let active;
  const lookup = id => {
    active ??= new Map(decisionsOf(entriesFor(project, spec.task)).map(row => [row.id, row]));
    const row = active.get(id);
    return row && (!row.flag || row.flag === "delegate") ? row : null;
  };
  const current = id => lookup(id) || reject("Use a current answer in this task. The decision may have changed.", 409);
  for (const q of questions) {
    if (q.type === "plan") {
      const plan = q.plan;
      if (!plan || typeof plan.text !== "string" || !plan.text.trim() || plan.text.length > 64000 ||
          (loadPrevious && "base" in plan) || (plan.replies && (!plan.previous || !Array.isArray(plan.replies)))) reject("Provide plan text and a previous round ID, never a base.");
      if (plan.previous) {
        if (!spec.task) reject("Use the original task for a plan revision.");
        const old = current(plan.previous + "/" + q.id);
        if (!old.plan || old.plan === "pending") reject("Use the current plan in this task.", 409);
        if (loadPrevious) bindPlan(q, loadPrevious(plan.previous), project, spec.task);
      }
    }
    if (q.amends == null) continue;
    if (!decisionId(q.amends) || q.type !== "text" || !q.mine || q.default?.length || q.optional || q.showIf?.length || changes.has(q.amends))
      reject("Use one explicit text answer per decision, with no default.");
    if (!amendable(current(q.amends))) reject("Use plan.previous to change a plan.");
    changes.add(q.amends);
  }
  // An owner can always return a snapshot with their comments. The old
  // checks cannot be attached to a replacement decision on the next pass.
  const outdated = [];
  fields.outcomes?.forEach((row, i) => {
    if (returning && !lookup(row.decision)) {
      outdated.push(row.decision);
      return;
    }
    const record = current(row.decision);
    if (record.plan === "revise" || row.decision !== spec.outcomes[i].decision)
      reject("Link outcomes to confirmed decisions in this task.");
  });
  return outdated;
}

export function checkSubmissions(spec, result, restored) {
  const hidden = new Set((result.ghosts || []).map(item => item.id));
  for (const q of spec.questions || []) {
    if (q.type !== "plan" && !q.amends) continue;
    const answer = result.answers?.[q.id];
    if (answer == null) {
      if (q.optional || hidden.has(q.id) || !isVisible(q, result.answers || {}, restored)) continue;
      reject("Confirm the plan or change, or explicitly skip it.");
    }
    if (typeof answer !== "object" || Array.isArray(answer) ||
        (answer.flag != null && !["skip", "none", "later", "explain"].includes(answer.flag)))
      reject("Give an explicit decision or skip this change.");
    if (result.importedFrom && (q.amends || q.plan?.previous)) reject("Confirm the revision in the original round.", 409);
    if (q.type === "plan" && (answer.planAction != null || answer.edits?.length || answer.planDraft || (!answer.flag && !q.optional)) &&
        !validPlanAnswer(q, answer)) reject("Confirm the plan and use exact, non-overlapping edit ranges.");
    if (q.amends && answer.flag && answer.text != null)
      reject("Confirm the new answer separately from any question for the agent.");
    if (q.amends && !answer.flag && (answer.auto || typeof answer.text !== "string" || !answer.text.trim()))
      reject("Enter the new answer or skip this change.");
  }
}

export function taskFlow(project, spec, self, evidence) {
  const all = entriesFor(project, spec.task);
  // A submitted review must not describe a newer correction as its baseline.
  const entries = all.slice(all.findIndex(e => e.round === self) + 1);
  const decisions = spec.task ? decisionsOf(entries) : [];
  const links = new Map(outcomeEvidence(spec, evidence).map(o => [o.decision, o]));
  const previous = latestOutcomes(entries);
  const visible = [];
  for (const row of decisions) {
    const outcome = links.get(row.id);
    if (outcome) {
      row.outcome = outcome;
      links.delete(row.id);
      const old = previous.get(row.id);
      if (old) {
        row.previousOutcome = { result: old.result, status: old.status };
        const before = previousResult(row.previousOutcome, outcome);
        if (before) row.before = before;
      }
    }
    // Always include every linked decision, even on a long-running task.
    if (outcome || visible.length < 100) visible.push(row);
  }
  const flow = { task: spec.task, decisions: visible, total: decisions.length };
  if (links.size) flow.outdated = [...links.keys()];
  const amendments = (spec.questions || []).filter(q => q.amends);
  if (amendments.length) {
    const records = spec.task ? decisions : decisionsOf(entries);
    flow.amendments = amendments.map(q => {
      const source = records.find(r => r.id === q.amends);
      return { id: q.id, decision: q.amends, ...(source ? { answer: source.answer, value: source.value, condition: source.condition, title: source.title } : { outdated: true }),
        related: dependents(project, spec.task, records, q.amends) };
    });
  }
  return flow;
}

// The agent selects the stage from the work in front of it. The owner's
// explicit choice takes priority over these suggestions.
const nextMode = {
  idea: "Use swipe for the remaining two-way choices. Omit questions already answered.",
  choice: "Offer ask with type plan for several decisions in a plan. Ask only what changes the work.",
  code: "Use review for the changes. Keep the same task on review and link outcomes to current answers.",
  screen: "Use visual to compare matched before and after captures. Name any missing evidence.",
};
export const STAGES = [...Object.keys(nextMode), "revision"];

function route(stage, entries) {
  if (!stage) return "";
  const modes = stage === "revision" ? ["review", "visual"] : stage === "code" ? ["review"] : stage === "screen" ? ["visual"] : [];
  const pending = new Set(modes);
  for (const prior of entries) {
    // Only the latest verdict of a given mode can close its own return.
    if (!prior.verdict || !pending.delete(prior.mode)) continue;
    if (!["return", "nits"].includes(prior.verdict)) continue;
    if (prior.workingTree)
      return "Run outline again for the selected files from working tree review " + prior.round +
        ". Check the fresh snapshot and open a review with the same task. Omit base, head and previous.";
    return "Use " + prior.mode + " with previous " + prior.round + " once the fix is ready. Show the changes and address the open remarks first.";
  }
  return nextMode[stage] || "No returned work to continue. Check the latest verdict before opening a new review.";
}

// A custom answer or a prototype may contain pages of text. Keep the ID
// usable and direct the agent to the complete record before acting.
function summary(row) {
  if (row.flag === "comparing") return "Comparing, no winner yet · " + row.value;
  if (row.flag === "incomplete") return "Still undecided";
  const text = row.value && !row.plan ? row.value + (row.condition ? " · Only if " + row.condition : "") : row.answer;
  if (text.length <= 420) return text;
  return text.slice(0, 360) + "… (read the full answer in history with query before acting)";
}

export function taskDigest(project, task, limit, stage) {
  const entries = entriesFor(project, task);
  const rows = decisionsOf(entries);
  const latest = latestOutcomes(entries);
  const decisions = rows.slice(0, limit).map(row => {
    const outcome = latest.get(row.id);
    let line = "[" + row.id + "] " + row.title + " → " + summary(row);
    if (row.plan && /^[\da-z]+-[\da-f]{6}$/.test(row.round)) {
      const dir = join(project.dataDir, "rounds", row.round);
      line += "\n  Plan source: " + join(dir, "spec.json");
      if (row.plan === "revise") line += "\n  Changes requested. Read " + join(dir, "answers.json") + " and return the updated plan for approval.";
    }
    if (!outcome) return line;
    const check = [outcome.check, outcome.version, outcome.exit != null ? "exit " + outcome.exit : "", outcome.gap].filter(Boolean).map(v => " · " + v).join("");
    return line + "\n  " + (outcome.status || "reported") + " · " + outcome.result + check;
  });
  for (const entry of entries.slice(0, limit)) {
    if (!/^[\da-z]+-[\da-f]{6}$/.test(entry.round)) continue;
    const report = readReceipt(join(project.dataDir, "rounds", entry.round))?.report;
    if (!report) continue;
    decisions.push(["Agent report (" + entry.round + ")", report.text, report.version, report.check].filter(Boolean).join(" · "));
    break;
  }
  const recent = entries.find(e => e.verdict);
  if (recent) decisions.unshift("Last " + recent.mode + " " + recent.round + " · " + recent.verdict);
  if (rows.length > limit) decisions.push("+" + (rows.length - limit) + " earlier answers. Raise limit for details.");
  return [route(stage, entries), decisions.length ? decisions.join("\n") : "No active decisions for this task."].filter(Boolean).join("\n");
}
