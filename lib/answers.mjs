// answers.mjs — answer files coming back from an exported page (export.mjs):
// check one against its round, and line several up to show where the people
// who answered disagree.

import { describe, digest } from "../ui/js/logic.js";
import { typeOf } from "../ui/js/types/index.js";
import { migrateAnswers } from "./migrate.mjs";

const FLAGS = new Set(["skip", "delegate", "explain", "none", "later"]);
const TEXT_MAX = 20_000;

const str = (v, max = TEXT_MAX) => (typeof v === "string" && v.trim() ? v.trim().slice(0, max) : undefined);

// Keeps what fits the round's questions; anything else is dropped with a warning.
export function checkAnswers(spec, raw) {
  // A 2.x file is read as format 3, in memory: the file itself is never touched.
  const file = migrateAnswers(raw);
  const errors = [];
  const warnings = [];
  if (!file || typeof file !== "object" || Array.isArray(file)) return { errors: ["not an answers file: expected a JSON object"], warnings, answers: {} };
  if (!file.answers || typeof file.answers !== "object" || Array.isArray(file.answers)) return { errors: ["not an answers file: no answers object"], warnings, answers: {} };
  const byId = new Map(spec.questions.map((q) => [q.id, q]));
  const answers = {};
  for (const [qid, raw] of Object.entries(file.answers)) {
    const q = byId.get(qid);
    if (!q) {
      warnings.push(`question "${qid}" is not in this round; dropped`);
      continue;
    }
    if (!raw || typeof raw !== "object") continue;
    const ids = new Set(q.options.map((o) => o.id));
    const r = {};
    // What is the type's own (picked options, an order, a value, a text) is its module's to check.
    Object.assign(r, typeOf(q).check?.(q, raw, { ids, str, warn: (m) => warnings.push(`${qid}: ${m}`) }));
    if (str(raw.other)) r.other = str(raw.other);
    if (str(raw.note)) r.note = str(raw.note);
    if (Array.isArray(raw.pins)) {
      r.pins = raw.pins
        .filter((p) => p && Number.isFinite(p.x) && Number.isFinite(p.y) && str(p.text, 2000))
        .slice(0, 50)
        .map((p) => ({ file: str(p.file, 200) || "", x: p.x, y: p.y, ...(Number.isFinite(p.width) ? { width: p.width } : {}), text: str(p.text, 2000) }));
      if (!r.pins.length) delete r.pins;
    }
    if (FLAGS.has(raw.flag)) r.flag = raw.flag;
    if (str(raw.condition)) r.condition = str(raw.condition);
    if (r.flag === "later" && str(raw.revisit)) r.revisit = str(raw.revisit);
    if (raw.auto === true) r.auto = true;
    // A question only the user may answer is never settled by someone else's auto-fill.
    if (q.mine && r.flag === "delegate") r.flag = "skip";
    answers[qid] = r;
  }
  if (!Object.keys(answers).length) errors.push("the file answers none of this round's questions");
  return { errors, warnings, answers };
}

// The comparable core of one answer: what was picked, ordered, rated or written.
function core(q, r) {
  // An auto-filled recommendation counts: by leaving the question, that person accepted it.
  if (!r || r.flag === "skip" || r.flag === "none" || r.flag === "later") return null;
  if (q.type === "plan" && r.planAction) {
    const edits = [...r.edits].sort((a, b) => a.start - b.start).map(e => [e.start, e.end, e.replacement, e.comment]);
    return JSON.stringify([r.planAction, edits]);
  }
  if (r.selected?.length) return `sel:${[...r.selected].sort().join(",")}${r.other ? `+${r.other.toLowerCase()}` : ""}`;
  if (r.order?.length) return `ord:${r.order.join(">")}`;
  if (r.value != null) return `val:${r.value}`;
  if (r.other) return `own:${r.other.toLowerCase()}`;
  return null;
}

// files: [{ name, answers, comment }] already checked. Returns per-question rows and the disagreements.
export function compareAnswers(spec, files) {
  const people = files.map((f, i) => f.name || `answer ${i + 1}`);
  const rows = [];
  for (const q of spec.questions) {
    const each = files.map((f) => f.answers[q.id]);
    if (each.every((r) => !r)) continue;
    const cores = each.map((r) => core(q, r)).filter(Boolean);
    const disagree = new Set(cores).size > 1;
    rows.push({ q, each, disagree });
  }
  return { people, rows, disagreements: rows.filter((r) => r.disagree) };
}

export function formatComparison(spec, files) {
  const { people, rows, disagreements } = compareAnswers(spec, files);
  const line = (q, each) => people.map((p, i) => `  - ${p}: ${describe(q, each[i])}${each[i]?.note ? ` — ${each[i].note.replace(/\n/g, " ")}` : ""}`).join("\n");
  const out = [`${people.length} people answered «${spec.title}»: ${people.join(", ")}.`];
  out.push(
    disagreements.length
      ? `They disagree on ${disagreements.length} question${disagreements.length === 1 ? "" : "s"}:\n${disagreements.map(({ q, each }) => `- ${q.title}\n${line(q, each)}`).join("\n")}`
      : "They agree on every question that more than one of them answered.",
  );
  const same = rows.filter((r) => !r.disagree);
  if (same.length) out.push(`Agreed or answered by one person:\n${same.map(({ q, each }) => `- ${q.title}\n${line(q, each)}`).join("\n")}`);
  for (const f of files.filter((f) => f.comment)) out.push(`${f.name || "Someone"} also wrote: ${f.comment}`);
  out.push("Nothing was settled: the round stays open. Ask the user how to resolve the disagreements, then import the agreed file (or ask again).");
  return out.join("\n\n");
}

// The digest of one checked file against a spec, for a round that is no longer open.
export const fileDigest = (spec, file) => digest(spec, { answers: file.answers, comment: file.comment });

// Keep unanswered requests visible in the final digest, including messages queued without a listener.
export function threadDigest(thread = []) {
  if (!thread.length) return "";
  return "The conversation:\n" + thread.map(m => {
    const unanswered = m.from === "user" && !thread.some(r => r.from === "agent" && r.askId === m.id);
    const choice = m.choice ? `\n  ${m.choice.text}: ${m.choice.options.join(" / ")}${m.picked !== undefined ? ` (picked: ${m.picked})` : " (not picked)"}` : "";
    const media = m.media ? `\n  Media: ${JSON.stringify(m.media)}` : "";
    return `${m.from === "user" ? "User" : "Agent"} [${m.id}] (${m.at}): ${m.text.replace(/\n/g, "\n  ")}${unanswered ? " — NOT answered" : ""}${choice}${media}`;
  }).join("\n");
}
