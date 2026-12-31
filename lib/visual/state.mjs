import { randomUUID } from "node:crypto";
import { atPoint, reportLine } from "./recheck.mjs";
import { words } from "./spec.mjs";

function refuse(message) {
  throw Object.assign(new Error(message), { status: 409 });
}
export function visualChange(rec, body) {
  const { op, task: taskId, evidence, side, ref, value } = body;
  if (op === "verify") {
    const row = rec.state.visual.marks.find(m => m.id === ref)?.recheck;
    if (!row || row.askId !== body.askId || row.result?.verdict !== "pass" || row.result.build !== rec.spec.range.head || typeof value !== "boolean")
      refuse("Confirm a passed recheck of this remark and build.");
    return { op, ref, value };
  }
  if (op === "resolve") {
    if (!rec.spec.replies?.some((r) => r.ref === ref) || !["open", "fixed"].includes(value))
      refuse("Unknown recheck item or resolution");
    const reply = rec.spec.replies.find(r => r.ref === ref);
    if (value === "fixed" && (["open","deferred"].includes(reply.status) ||
        ((reply.recheck || reply.original.recheck) && reply.recheck?.verdict !== "pass")))
      refuse("This remark needs a passing recheck on this build.");
    return { op, ref, value };
  }
  const task = rec.spec.tasks.find((t) => t.id === taskId);
  if (!task) refuse("Unknown visual task");
  if (op === "decision") {
    if (value === null) return { op, task: task.id, value: null };
    if (!["accept", "reject", "conditional", "later"].includes(value)) refuse("Unknown task decision");
    const decision = { choice: value };
    if (value === "conditional" || value === "later") decision.note = words(body.note, "a condition or reminder");
    return { op, task: task.id, value: decision };
  }
  if (op === "check" || op === "gap") {
    if (typeof value !== "boolean" || (op === "gap" && !task.gap)) refuse("Unknown gap or invalid check");
    return { op, task: task.id, value };
  }
  if (op !== "mark" || !["before", "after"].includes(side)) refuse("Invalid visual action or side");
  const pair = task.evidence.find((e) => e.id === evidence);
  if (!pair?.[side]) refuse("Missing evidence for that side");
  const mark = {
    id: randomUUID(),
    round: rec.id,
    task: task.id,
    evidence,
    side,
    revision: rec.spec.range[side === "before" ? "base" : "head"],
    label: pair.label,
    viewport: pair.viewport,
    theme: pair.theme,
    fixture: pair.fixture,
    state: pair.state,
    text: words(body.text, "the remark"),
  };
  if (body.time != null) {
    if (
      !pair[side].video ||
      !Number.isFinite(body.time) ||
      body.time < 0 ||
      [body.x, body.y, body.w, body.h].some((v) => v != null)
    )
      refuse("Invalid video timestamp");
    mark.time = body.time;
  } else {
    const fraction = (n) => Number.isFinite(n) && n >= 0 && n <= 1;
    if (!pair[side].image || !fraction(body.x) || !fraction(body.y)) refuse("Invalid image point");
    Object.assign(mark, { x: body.x, y: body.y });
    if (body.w != null || body.h != null) {
      if (!fraction(body.w) || !fraction(body.h) || body.x + body.w > 1.000001 || body.y + body.h > 1.000001)
        refuse("Invalid image region");
      Object.assign(mark, { w: body.w, h: body.h });
    }
  }
  const element = atPoint(pair[side].elements, mark);
  if (element && mark.time == null) mark.element = element;
  return { op, mark };
}
export function applyVisual(visual, change) {
  if (change.op === "mark") return { ...visual, marks: [...visual.marks, change.mark] };
  if (change.op === "verify") return { ...visual, marks: visual.marks.map(m => m.id === change.ref
    ? { ...m, recheck: { ...m.recheck, confirmed: change.value } } : m) };
  if (change.op === "decision") {
    const decisions = { ...visual.taskDecisions };
    if (change.value) decisions[change.task] = change.value;
    else delete decisions[change.task];
    return { ...visual, taskDecisions: decisions };
  }
  const field = { resolve: "resolutions", gap: "gaps", check: "checks" }[change.op];
  return { ...visual, [field]: { ...visual[field], [change.ref ?? change.task]: change.value } };
}
export function visualVerdict(spec, state, payload) {
  if (payload.cancelled) return { cancelled: true, digest: "Visual acceptance cancelled" };
  if (payload.dismissed) return { dismissed: true, digest: "Visual acceptance dismissed" };
  const { verdict } = payload;
  const note = payload.note ? words(payload.note, "the verdict note") : "";
  const decisions = Object.entries(state.taskDecisions || {});
  if (!["return", "approve"].includes(verdict)) refuse("Choose approve or return");
  if (verdict === "approve") {
    if (state.marks.some(m => m.recheck && !m.recheck.confirmed))
      refuse("Confirm pending rechecks or return the work.");
    if (decisions.some(([, d]) => d.choice === "reject" || d.choice === "later"))
      refuse("Resolve rejected or deferred tasks before approval");
    if (spec.tasks.some((t) => t.manualOnly && !state.checks[t.id]))
      refuse("Complete the manual check before approval");
    if (spec.tasks.some((t) => t.gap && !state.checks[t.id] && !state.gaps[t.id]))
      refuse("Acknowledge each evidence gap before approval");
    if (spec.replies?.some((r) => state.resolutions[r.ref] !== "fixed"))
      refuse("Recheck every returned remark before approval");
  } else if (!note && !state.marks.length && !decisions.some(([, d]) => d.choice !== "accept") && !spec.replies?.some((r) => state.resolutions[r.ref] !== "fixed"))
    refuse("Add a remark or a note for the return");
  return {
    verdict,
    note,
    digest: [
      `${spec.title} — ${verdict}`,
      note,
      ...decisions.map(([id, d]) => `${id}: ${d.choice}${d.note ? " — " + d.note : ""}`),
      ...(spec.replies ?? []).map(
        (r) => `${state.resolutions[r.ref] ?? "open"}: ${r.original.text} [${r.ref}] — ${r.text}`,
      ),
      ...state.marks.map(
        (m) =>
          `${m.task} / ${m.evidence} / ${m.side} ${m.time != null ? m.time + "s" : [m.x, m.y].join(", ")}: ${m.text} [${m.id}]${reportLine(m) ? " · " + reportLine(m) : ""}`,
      ),
    ]
      .filter(Boolean)
      .join("\n"),
  };
}
