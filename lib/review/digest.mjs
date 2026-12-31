// digest.mjs — what the agent reads when a review ends: the verdict, then every comment by kind with
// its file, line and the line's code. Pure.

import { threadDigest } from "../answers.mjs";
import { carriedFixes, decisionIds, itemLabel, markedResolutions } from "./resolved.mjs";
import { checkState } from "./spec.mjs";

export const outdatedNotice = ids => ids?.length
  ? "The following decisions changed during review. Check the current answers before revising: " + ids.join(", ") : "";

export const VERDICTS = ["approve", "nits", "return"];
const VERDICT_WORDS = { approve: "APPROVED", nits: "APPROVED WITH NITS", return: "RETURNED" };
const count = (n, one, many) => `${n} ${n === 1 ? one : many}`;
const quote = (text) => String(text).replace(/\n/g, "\n   ");

// The result of a review round, as it goes into the log and answers.json.
//   comments: [{ id, kind: "fix" | "nit" | "question", hunk, file, line?, side?, code?, chapter?, text, reply? }]
//   questions are the dialog's entries: asked on the page, answered (or not) by the agent while it was open.
//   lineKind(hunk, side, line) → "add" | "del" | "ctx" | undefined: what the commented line is in the diff.
export function reviewResult({ base, spec, meta, placed, pieces = [], review, dialog, payload = {}, extra = {}, lineKind = () => undefined }) {
  const followup = meta.previous ? {
    previous: meta.previous,
    resolved: markedResolutions(meta.resolved, review.resolutionOwners).map(({ anchor, ...row }) => row),
  } : {};
  if (payload.cancelled) return { ...base, ...followup, cancelled: true, ...(base.thread?.length ? { digest: threadDigest(base.thread) } : {}) };
  const chapterOf = (hunk) => (Object.hasOwn(placed.where, hunk) ? (placed.where[hunk].chapter ?? "") : "");
  const isRead = (id) => Object.hasOwn(review.read, id);
  const lineOf = (hunk, at) => {
    if (!Number.isInteger(at.line)) return {};
    const change = lineKind(hunk, at.side, at.line);
    return { line: at.line, side: at.side, ...(change ? { change } : {}) };
  };
  const typed = review.comments.map((c) => ({ id: c.id, kind: c.kind, hunk: c.hunk, file: c.file ?? "", ...lineOf(c.hunk, c), ...(c.code !== undefined ? { code: c.code } : {}), chapter: chapterOf(c.hunk), text: c.text }));
  const asked = dialog
    .filter((d) => d.ask)
    .map((d) => ({ id: d.id, kind: "question", hunk: d.qid, file: d.file ?? "", ...lineOf(d.qid, d), ...(d.code !== undefined ? { code: d.code } : {}), chapter: chapterOf(d.qid), text: d.ask, ...(d.reply?.text ? { reply: d.reply.text } : {}) }));
  const verdict = VERDICTS.includes(payload.verdict) ? payload.verdict : extra.dismissed ? null : "return";
  const scope = meta.workingTree;
  const workingTree = scope && { files: scope.files, mixed: scope.mixed, ...(scope.expandedFrom && { expandedFrom: scope.expandedFrom }) };
  const requirement = meta.reviewers;
  const result = {
    ...base,
    ...extra,
    ...followup,
    ...(verdict ? { verdict } : {}),
    ...(typeof payload.note === "string" && payload.note.trim() ? { note: payload.note.trim() } : {}),
    range: { base: meta.base, head: meta.head, ...(workingTree && { workingTree }), baseRef: meta.baseRef, headRef: meta.headRef, ...(meta.newer ? { newer: meta.newer } : {}) },
    decisions: spec.chapters.flatMap((c) => (c.focus ?? []).filter((f) => f.kind === "decision" && f.question).map((f) => {
      const unique = c.focus.filter(other => other.kind === "decision" && other.question && other.at === f.at).length === 1;
      const answer = unique ? review.decisions?.[c.id]?.[f.at] ?? null : null;
      const lang = review.decisionLang?.[c.id]?.[f.at] ?? spec.lang;
      const labels = f.options ?? (lang === "ru" ? ["Да", "Нет"] : ["Yes", "No"]);
      return { chapter: c.id, at: f.at, question: f.question, answer, label: answer === null ? null : labels[answer === "yes" ? 0 : 1] };
    })),
    reviewers: {
      // Delivery can rebuild the digest after the branch head moves.
      ...(requirement ? { requirement: { required: requirement.required, reason: requirement.reason } } : {}),
      ran: spec.reviewers?.ran ?? [], skipped: spec.reviewers?.skipped ?? [], none: spec.reviewers?.none ?? "",
      findings: (spec.reviewers?.findings ?? []).map(({ id, role, severity, at, text, why, line }) => {
        const saved = review.findingDecisions && Object.hasOwn(review.findingDecisions, id) ? review.findingDecisions[id] : null;
        return { id, role, severity, ...(at === undefined ? {} : { at }), text, ...(why === undefined ? {} : { why }), ...(line === undefined ? {} : { line }), decision: saved?.decision ?? null, ...(saved?.reason ? { reason: saved.reason } : {}) };
      }),
    },
    comments: [...typed, ...asked],
    read: spec.chapters.filter((c) => isRead(c.id)).map((c) => c.id),
    unread: spec.chapters.filter((c) => !isRead(c.id)).map((c) => c.id),
    checks: { failed: spec.checks.filter((c) => checkState(c) === "failed").length, missing: spec.checks.filter((c) => checkState(c) === "missing").length, total: spec.checks.length },
    coverage: coverageOf(pieces, review.coverage),
    sorted: placed.sorted,
    total: placed.total,
  };
  // A finding may have a custom id that happens to match a comment or question id.
  const commentIds = new Set(result.comments.map(c => c.id));
  const reserved = new Set([...commentIds, ...result.reviewers.findings.map(f => f.id)]);
  for (const f of result.reviewers.findings) {
    if (!commentIds.has(f.id)) continue;
    let ref = `finding-${f.id}`;
    while (reserved.has(ref)) ref = `finding-${ref}`;
    f.ref = ref;
    reserved.add(ref);
  }
  result.decisions = decisionIds(result);
  result.digest = reviewDigest(spec, result);
  return result;
}

// The commented line as a diff shows it: added, removed, or a context line (no mark).
const MARK = { add: "+", del: "-", ctx: " " };
const where = (c) => `${c.file || c.hunk}${Number.isInteger(c.line) ? `:${c.line}${c.side === "old" ? " (old side)" : ""}` : ""}`;

function section(title, comments, spec, tail = () => "", findings = []) {
  const titleOf = (id) => spec.chapters.find((c) => c.id === id)?.title ?? "";
  const lines = comments.map((c, i) => {
    const chapter = c.chapter ? ` · chapter «${titleOf(c.chapter)}»` : "";
    const code = c.code !== undefined && c.code.trim() ? `\n   ${MARK[c.change] ?? (c.side === "old" ? "-" : "+")} ${c.code.trim().slice(0, 200)}` : "";
    return `${i + 1}. [${c.id}] ${where(c)}${chapter}${code}\n   ${quote(c.text)}${tail(c)}`;
  });
  for (const f of findings) lines.push(`${lines.length + 1}. [${f.ref ?? f.id}] ${f.role} (${f.severity})${f.at ? ` · ${f.at}` : ""}\n   ${quote(f.text)}${f.reason ? `\n   Owner's reason: ${quote(f.reason)}` : ""}`);
  return lines.length ? `${title} (${lines.length}):\n${lines.join("\n")}` : "";
}

function teamLine(spec, { ran = [], skipped = [], none, requirement } = {}) {
  if (!requirement && !spec.reviewers) return "";
  if (!ran.length && requirement?.required === false) return `Reviewers: not required (${requirement.reason})`;
  const parts = [
    ran.map(r => `${r.role} (${r.verdict})`).join(", "),
    skipped.length ? `skipped: ${skipped.map(r => `${r.role} (${r.why})`).join(", ")}` : "",
    none ? `none (${none})` : "",
  ].filter(Boolean);
  return `Reviewers: ${parts.join("; ") || "none ran"}`;
}

function resolutionDigest(result, carried) {
  if (!result.previous) return "";
  const unmarked = result.resolved.filter(row => row.owner === null);
  const accepted = result.resolved.filter(row => row.owner === "accepted");
  const answered = accepted.filter(row => row.original.answer).map(row => `\n- ${itemLabel(row)}`).join("");
  const rejected = carried.filter(row => row.owner === "notFixed").map(row => {
    const note = row.note ? `\n  Your note: ${quote(row.note)}` : "";
    return `- ${itemLabel({ ...row, ref: row.id })}${note}`;
  });
  return [
    "Your fixes, as the owner judged them",
    rejected.length ? `Not fixed (${rejected.length}):\n${rejected.join("\n")}` : "",
    unmarked.length ? `Not marked (${unmarked.length}):\n${unmarked.map(row => `- ${itemLabel({ ...row, ref: carried.find(c => c.ref === row.ref)?.id ?? row.ref })}`).join("\n")}` : "",
    `Accepted (${accepted.length})${answered}`,
  ].filter(Boolean).join("\n");
}

export function reviewDigest(spec, result) {
  const of = (kind) => result.comments.filter((c) => c.kind === kind);
  const [fix, nit, question] = [of("fix"), of("nit"), of("question")];
  const findings = result.reviewers?.findings ?? [];
  const fixing = findings.filter(f => f.decision === "fix");
  const open = question.filter((q) => !q.reply).length;
  const carried = carriedFixes(result);
  const toFix = fix.length + fixing.length + carried.length + (result.decisions ?? []).filter(d => d.answer === "no").length;
  const counts = [toFix && count(toFix, "to fix", "to fix"), nit.length && count(nit.length, "nit", "nits"), question.length && `${count(question.length, "question", "questions")}${open ? ` (${open} not answered)` : ""}`].filter(Boolean);
  const unread = result.unread.map((id) => `«${spec.chapters.find((c) => c.id === id)?.title ?? id}»`);
  const verdict = result.verdict ? `Verdict: ${VERDICT_WORDS[result.verdict]}${result.range?.head ? ` at ${result.range.head.slice(0, 7)} (${result.range.headRef || "HEAD"})` : ""}.` : "No verdict.";
  const head = [
    counts.length ? `Comments: ${counts.join(", ")}.` : "No comments.",
    `Chapters viewed: ${result.read.length} of ${spec.chapters.length}${unread.length ? ` (not viewed: ${unread.join(", ")})` : ""}.`,
    result.verdict && result.verdict !== "return" && (result.checks.failed || result.checks.missing)
      ? `Approved with checks not green: ${[result.checks.failed && `${result.checks.failed} failed`, result.checks.missing && `${result.checks.missing} not run`].filter(Boolean).join(", ")}.`
      : "",
    result.coverage ? coverageLine(result.coverage) : "",
    result.total > result.sorted ? `${result.total - result.sorted} of ${result.total} hunks were in no chapter.` : "",
  ].filter(Boolean);
  return [
    [verdict + (result.previous ? `\nFollow-up to round ${result.previous.round}.\n` : " ") + head.join(" "), teamLine(spec, result.reviewers)].filter(Boolean).join("\n"),
    resolutionDigest(result, carried),
    outdatedNotice(result.outdatedDecisions),
    result.range?.workingTree ? "Files in this working tree snapshot: " + result.range.workingTree.files.join(", ") : "",
    result.range?.workingTree?.mixed?.length ? "Review the entire mixed file(s): " + result.range.workingTree.mixed.join(", ") : "",
    result.range?.workingTree?.expandedFrom ? "The owner added files after the checks. Recheck the expanded version." : "",
    result.range?.newer?.workingTree ? "The working tree changed or is unavailable. Recheck and open a fresh snapshot." :
    result.range?.newer ? `Branch head ${result.range.newer.head.slice(0, 7)} differs from snapshot ${result.range.head.slice(0, 7)}; the approval covers only the named commit.` : "",
    result.note ? `The reviewer's note:\n> ${result.note.replace(/\n/g, "\n> ")}` : "",
    result.decisions?.length ? `Decisions (${result.decisions.length}):\n${result.decisions.map((d, i) => `${i + 1}. [${d.id ?? `d${i + 1}`}] ${d.at}\n   ${d.question} — ${d.answer === null ? "NOT answered" : d.label}`).join("\n")}\nA decision answered "no" is something to fix.` : "",
    threadDigest(result.thread),
    section("To fix", fix, spec, undefined, fixing),
    section("Reviewer findings left open", [], spec, undefined, findings.filter(f => f.decision === null)),
    section("Dismissed by the owner", [], spec, undefined, findings.filter(f => f.decision === "dismissed")),
    section("Nits", nit, spec),
    section("Questions", question, spec, (c) => (c.reply ? "\n   (you answered on the page)" : "\n   NOT answered yet: answer it in chat")),
  ]
    .filter(Boolean)
    .join("\n\n");
}

// What the agent reads back from wait when the review ends.
export function formatReviewResult(result, outPath) {
  const next = {
    return: result.range?.workingTree
      ? "The change was returned. Address the open items. Run outline on the selected files again, recheck the new version and open a fresh working tree review. Omit base, head and previous."
      : "The change was returned. Fix what is under \"To fix\" or \"Not fixed\", then commit. Run outline on the new head, fill in resolved for the previous items, lint, and call review again.",
    nits: "Approved with nits: fix the nits or say why not; no new review round is needed. Merging stays under the repository's own rules: the page merged nothing.",
    approve: "Approved. Merging stays under the repository's own rules: the page merged nothing.",
  }[result.verdict];
  const findings = result.reviewers?.findings?.length ? 'Fix what is under "To fix". Use your judgment on open findings and report what you did with each. Leave dismissed findings alone.' : "";
  return [result.digest, findings, `Review «${result.title}» is finished.`, `Full JSON: ${outPath}`, next].filter(Boolean).join("\n\n");
}

// Coverage is independent of chapter marks and is conservative for rounds stored before it existed.
export function coverageOf(pieces, states = {}) {
  const files = new Map();
  let opened = 0, part = 0;
  for (const p of pieces) {
    if (!files.has(p.file)) files.set(p.file, { file: p.file, pieces: 0, opened: 0, part: 0 });
    const f = files.get(p.file);
    f.pieces++;
    if (states[p.id] === "opened") { opened++; f.opened++; }
    else if (states[p.id] === "part") { part++; f.part++; }
  }
  return { total: pieces.length, opened, part, unopened: pieces.length - opened - part, files: [...files.values()].filter((f) => f.opened < f.pieces) };
}

function coverageLine(c) {
  const names = c.files.slice(0, 5).map((f) => f.file).join(", ");
  const more = c.files.length > 5 ? ` and ${c.files.length - 5} more` : "";
  return `Opened ${c.opened} of ${c.total} pieces; in part ${c.part}; not opened ${c.unopened}${names ? ` (${names}${more})` : ""}.`;
}
