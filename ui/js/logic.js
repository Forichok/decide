// logic.js — pure answer logic shared by the page and the Node client.
// An "answer" is the page state of one question; finalizeAnswers() strips it
// down to what the agent reads. The digest is always in English: it is for
// the agent, whatever language the page and the questions are in.

import { evaluate, hasAnswer } from "./rules.js";
import { answerIssues } from "./issues/model.js";
import { recommendedIds } from "./types/shared.js";
import { typeOf } from "./types/index.js";

export { recommendedIds };

export const FLAGS = {
  explain: "explain in more detail",
  delegate: "up to the agent",
  skip: "skipped",
};

// The ready answers of a choice question (ui/js/quick.js): a flag that settles the question without a pick.
// "none" asks the agent for other options; "later" parks the decision with a condition to come back to it.
export const READY_FLAGS = ["none", "later"];
export const isReadyFlag = (flag) => READY_FLAGS.includes(flag);

// The common fields of a blank answer; the type adds what it owns (selected, order…).
export function emptyAnswer(q) {
  return { selected: [], other: "", note: "", attachments: [], pins: [], order: [], value: null, text: "", flag: null, touched: false, ...typeOf(q).emptyAnswer(q) };
}

export function isVisible(q, answers, forced) {
  if (forced?.get(q.id) === "shown") return true;
  return q.showIf.every((c) => {
    const sel = answers[c.q]?.selected || [];
    if (c.in.length && !c.in.some((id) => sel.includes(id))) return false;
    return !c.notIn.some((id) => sel.includes(id));
  });
}

// A question answered "none of these" or "later" counts as answered: the user dealt with it.
export const isAnswered = (q, a) => Boolean(a) && (isReadyFlag(a.flag) || typeOf(q).isAnswered(q, a));

// A question marked mine waits for the user's own answer: handing it to the agent doesn't resolve it.
export function isResolved(q, a) {
  if (a?.flag === "explain" && ((q.type === "plan" && (a.planDraft || a.planAction)) || q.amends)) return false;
  if (q.mine && a?.flag === "delegate") return isAnswered(q, a);
  return q.optional || Boolean(a?.flag) || isAnswered(q, a);
}

// Visible required questions marked mine that still have no answer: Done waits for them.
export const missingMine = (spec, answers) => visibleQuestions(spec, answers).filter((q) => q.mine && !q.optional && !isResolved(q, answers[q.id]));

export function visibleQuestions(spec, answers, forced) {
  return spec.questions.filter((q) => isVisible(q, answers, forced));
}

export function progress(spec, answers, forced) {
  const visible = visibleQuestions(spec, answers, forced).filter((q) => !q.optional);
  return { resolved: visible.filter((q) => isResolved(q, answers[q.id])).length, total: visible.length };
}

// The one count the page shows (header, cards, footer): visible questions that have an answer.
// A rank counts once touched or when it starts with a default order, a scale once a value is
// set or when it starts with a default; handing a question to the agent counts too, skipping does not.
export function isCounted(q, a) {
  if (!a) return false;
  if (a.flag === "delegate") return true;
  if (isAnswered(q, a)) return true;
  if (q.type === "rank") return Boolean(a.touched) || Boolean(q.default?.length);
  if (q.type === "scale") return Number.isFinite(a.value) || Boolean(a.selected?.length);
  return false;
}

export function progressOf(spec, answers, forced) {
  const visible = visibleQuestions(spec, answers, forced);
  return { answered: visible.filter((q) => isCounted(q, answers[q.id])).length, total: visible.length };
}

// One segment per visible question for the progress bar: answered / current / skipped / stale / open.
export function segmentsOf(spec, answers, current, forced) {
  return visibleQuestions(spec, answers, forced).map((q) => {
    const a = answers[q.id];
    const state = q.id === current ? "current" : a?.stale ? "stale" : a?.flag === "skip" ? "skipped" : isCounted(q, a) ? "answered" : "open";
    return { id: q.id, state };
  });
}

// Give partially supplied patch items the same lists in live rounds and exports.
const LISTS = ["tags", "pros", "cons", "metrics", "images", "video", "links"];
export function withLists(item) {
  const out = { ...item };
  for (const k of ["images", "video", "links", "showIf", "dependsOn", "default"]) if (!Array.isArray(item[k])) out[k] = [];
  if (Array.isArray(item.options)) out.options = item.options.map((o) => ({ ...Object.fromEntries(LISTS.filter((k) => !Array.isArray(o?.[k])).map((k) => [k, []])), ...o }));
  return out;
}

export function withRecommendation(q, a) {
  return typeOf(q).recommend?.(q, a, recommendedIds(q)) ?? a;
}

// Build the agent-facing answers map. fill decides what happens to unresolved
// required questions: "recommend" (or true) takes the recommendation and marks
// them { flag: "delegate", auto: true }; "skip" leaves them open as
// { flag: "skip", auto: true }.
export function finalizeAnswers(spec, answers, options) {
  return planAnswers(spec, answers, options).answers;
}

// Preview and submit the same questions. Start with the ones the user saw:
// taking a recommendation must never fill a previously hidden follow-up.
export function planAnswers(spec, answers, { fill = false, forced } = {}) {
  const visible = visibleQuestions(spec, answers, forced);
  const draft = Object.fromEntries(visible.map(q => [q.id, answers[q.id] || emptyAnswer(q)]));
  const open = visible.filter(q => !isResolved(q, draft[q.id]));
  const proposed = { ...draft };
  const automatic = new Map();
  if (fill) {
    for (const q of open) {
      const skip = fill === "skip" || q.mine;
      automatic.set(q.id, skip ? "skip" : "delegate");
      proposed[q.id] = skip ? { ...draft[q.id], flag: "skip" } : withRecommendation(q, draft[q.id]);
    }
  }

  const ghosts = fill && fill !== "skip" && open.length
    ? recommendationGhosts(spec, visible, open, draft, proposed, forced)
    : new Map();
  const questions = visible.filter(q => !ghosts.has(q.id));
  const out = {};
  for (const q of questions) {
    // A delegate flag from the user keeps the displayed ranking. A fallback
    // without a recommendation must not turn its untouched order into a pick.
    const r = compact(q, proposed[q.id]);
    if (automatic.has(q.id)) Object.assign(r, { flag: automatic.get(q.id), auto: true });
    if (Object.keys(r).length || q.type !== "text") {
      const refs = spec.issues && answerIssues(q, r).issueRefs;
      if (refs?.length) r.issueRefs = refs;
      out[q.id] = r;
    }
  }
  return { questions, answers: out, open: open.filter(q => !ghosts.has(q.id)) };
}

// A recommendation can hide an automatic answer, but never a person's input.
// Only on conflict, try the picks in order and delegate without any pick that
// would hide that input. This keeps independent recommendations intact.
function recommendationGhosts(spec, visible, open, draft, proposed, forced) {
  if (!spec.rules?.length && !visible.some(q => q.showIf.length)) return new Map();
  const hidden = values => evaluate(spec, values, { forced }).ghosts;
  const protectedInput = q => {
    const a = draft[q.id];
    return (q.mine && !q.optional) || a.flag || hasAnswer(a) || isAnswered(q, a)
      || a.note.trim() || a.attachments.length || a.pins?.length;
  };
  const keep = visible.filter(protectedInput);
  const conflicts = ghosts => keep.some(q => ghosts.has(q.id));
  const ghosts = hidden(proposed);
  if (!conflicts(ghosts)) return ghosts;
  const accepted = { ...draft };
  for (const { id } of open) {
    accepted[id] = proposed[id];
    if (conflicts(hidden(accepted))) {
      proposed[id] = draft[id];
      accepted[id] = draft[id];
    }
  }
  return hidden(proposed);
}

function compact(q, a) {
  // The type keeps what is its own; the picked options come first, as they always did.
  const { selected, ...own } = typeOf(q).compact?.(q, a) ?? {};
  const r = {};
  if (selected) r.selected = selected;
  if (a.other.trim()) r.other = a.other.trim();
  Object.assign(r, own);
  const note = [a.flag === "none" && a.noteBeforeNone?.trim(), a.note.trim()].filter(Boolean).join("\n");
  if (note) r.note = note;
  // "Yes, but…": the requirement belongs to what was picked, so it goes only with a pick.
  if (a.condition?.trim() && (r.selected?.length || r.other)) r.condition = a.condition.trim();
  if (a.flag === "later" && a.revisit?.trim()) r.revisit = a.revisit.trim();
  if (a.attachments.length) r.attachments = [...a.attachments];
  // Notes pinned on a mockup: where (in % of the frame, and at which layout width) and what.
  if (a.pins?.length) r.pins = a.pins.map(({ src, x, y, width, text }) => ({ file: fileName(src), x, y, ...(width ? { width } : {}), text }));
  if (a.flag) r.flag = a.flag;
  return r;
}

const fileName = (src) => {
  // An exported file carries its pictures as data: URIs with the original name kept in a parameter.
  const named = String(src || "").match(/^data:[^,]*;name=([^;,]+)/);
  if (named) return decodeURIComponent(named[1]);
  const last = String(src || "").split(/[?#]/)[0].split("/").pop();
  try {
    return decodeURIComponent(last);
  } catch {
    return last;
  }
};

// The digest's wording. The page passes its own translation of the same keys.
const WORDS = {
  explain: `❓ ${FLAGS.explain}`,
  skip: `⏭ ${FLAGS.skip}`,
  delegate: `🤝 ${FLAGS.delegate}`,
  autoSkip: "⏭ no answer, left open",
  autoDelegate: "🤝 no answer → the recommendation",
  against: (recs) => `(against the recommendation: ${recs})`,
  own: (text) => `own option: "${text}"`,
  yesBut: (text) => `Yes, but: ${text}`,
  none: (note) => `None of these; suggest others${note ? `: ${note}` : ""}`,
  later: (revisit) => `Later${revisit ? `: ${revisit}` : ""}`,
};

// A delegated question can have no recommendation at all, for example a free text field.
export function usesRecommendation(q, r) {
  if (q.type === "tradeoff") return Number.isFinite(q.recommendedAt) && r?.value === q.recommendedAt;
  if (q.type === "rank") return Boolean(q.default?.length && q.default.every((id, i) => r?.order?.[i] === id));
  if (!r?.selected?.length || r.other) return false;
  const rec = recommendedIds(q);
  return r.selected.every(id => rec.includes(id));
}

export function describe(q, r, w = WORDS) {
  if (!r) return "—";
  const parts = [];
  if (r.flag === "explain") parts.push(w.explain);
  if (r.flag === "skip") parts.push(r.auto ? w.autoSkip : w.skip);
  if (r.flag === "delegate") parts.push(r.auto && usesRecommendation(q, r) ? w.autoDelegate : w.delegate);
  // The page may pass a translation without the ready answers: the English words fill in.
  if (r.flag === "none") parts.push((w.none ?? WORDS.none)(r.note));
  if (r.flag === "later") parts.push((w.later ?? WORDS.later)(r.revisit));
  const own = typeOf(q).describe(q, r, w);
  if (own) parts.push(own);
  if (r.condition) parts.push((w.yesBut ?? WORDS.yesBut)(r.condition));
  return parts.join(" · ") || "—";
}

// What the agent reads after the arrow for one answered question (the journal's record says the same).
// The compact result omits the page's empty fields and touched markers.
// Reuse each type's completeness rule without filling in default choices.
export function decided(q, answer) {
  if (!answer) return false;
  if (answer.flag) return answer.flag === "delegate" && !q.mine;
  if (q.type === "rank") return answer.touched !== false && !!answer.order?.length;
  if (q.type === "tune") return !!answer.values && (!!answer.picked || !answer.candidates?.length);
  return typeOf(q).isAnswered(q, { selected: [], text: "", other: "", pairs: [], ...answer });
}

export const answerText = (q, r) => `${describe(q, r)}${q.mine && r?.flag === "skip" ? " (theirs to decide: don't pick for them)" : ""}`;

export function digest(spec, result) {
  const lines = [];
  const answers = result.answers || {};
  let n = 0;
  for (const q of spec.questions) {
    const r = answers[q.id];
    if (!r) continue;
    n += 1;
    const refs = spec.issues && answerIssues(q, r).issueRefs;
    const context = refs?.length ? " [" + refs.join(", ") + "]" : "";
    lines.push(`${n}. [${q.id}]${context} ${q.title} → ${answerText(q, r)}`);
    // The "none of these" note is already part of the line above.
    if (r.note && r.flag !== "none") lines.push(`   ✎ ${r.note.replace(/\n/g, "\n     ")}`);
    for (const f of r.attachments || []) lines.push(`   📎 ${f}`);
    for (const p of r.pins || []) lines.push(`   📍 ${p.file}${p.width ? ` at ${p.width}px` : ""} (x ${p.x}%, y ${p.y}%): ${p.text}`);
  }
  if (spec.leftOut?.length) lines.push(`Not asked, to fit the user's ${spec.budget}-minute budget: ${spec.leftOut.map((q) => `[${q.id}] ${q.title}`).join("; ")}`);
  if (result.comment) lines.push(`Comment: ${result.comment}`);
  for (const f of result.attachments || []) lines.push(`📎 ${f}`);
  return lines.join("\n");
}

// What a reply changed, as a list the page shows under it: [{op: "add"|"replace"|"remove", title}].
// From reply.changes (already a list) or from reply.patch ({add, replace, remove} of questions or cards).
export function changesOf(reply) {
  if (!reply || typeof reply !== "object") return [];
  const named = (x) => (typeof x === "string" ? x : x?.title || x?.label || x?.id || "");
  if (Array.isArray(reply.changes)) {
    return reply.changes.map((c) => ({ op: ["add", "replace", "remove"].includes(c?.op) ? c.op : "replace", title: named(c) })).filter((c) => c.title);
  }
  const patch = reply.patch;
  if (!patch || typeof patch !== "object") return [];
  const out = [];
  for (const op of ["add", "replace", "remove"]) {
    const list = Array.isArray(patch[op]) ? patch[op] : patch[op] ? [patch[op]] : [];
    for (const item of list) if (named(item)) out.push({ op, title: named(item) });
  }
  return out;
}
