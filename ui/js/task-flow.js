// The journal supplies the original answer. The agent reports what it found.
// A match without a check and a destination stays visible with the gaps.
import { recordText } from "./record-text.js";
import { h } from "./dom.js";
import { t } from "./i18n.js";
import { onEvent } from "./net.js";
import { outcomeEvidence, previousResult } from "./outcome-evidence.js";

export const outdatedVerdictNotice = (hidden = false) => h("p.tf-warn.tf-outdated", { hidden, role: "alert", tabindex: "-1" }, t("flow.outdatedVerdict"));

function report(row, jump, mode) {
  const o = row.outcome;
  const value = recordText(row, t);
  const status = o?.status === "met" && (!o.check || !o.target) ? "reported" : o?.status || "reported";
  return h("div.tf-row", { dataset: { decision: row.id } },
    h("div.tf-choice", {}, h("span.tf-label", {}, row.title), h("strong", {}, value)),
    o ? h("div.tf-result", { class: status },
      h("span.tf-label", {}, t("flow." + status)),
      h("strong", {}, o.result),
      o.gap && h("span.tf-warn", {}, t("flow." + o.gap)),
      row.before && row.before !== o.result && h("span.tf-before", {}, t("flow.before"), " · ", row.before),
      o.check && h("span.tf-check", {}, h("b", {}, t("flow.check")), " · ", o.check,
        o.gap !== "version" && o.exit != null && [" · ", t("cr.exit", o.exit)],
        o.version && h("code", { title: o.version }, " · ", o.version.slice(0, 10))),
      o.target && jump && h("button.link-btn", { type: "button", onclick: () => jump(o.target, o) },
        t(mode === "review" ? "flow.code" : "flow.screen"), o.at && " · " + o.at))
      : jump && h("span.tf-warn", {}, t("flow.unlinked")));
}

function previous(change) {
  return h("section.task-return", {},
    h("span.tf-label", {}, t("flow.earlier"), change.title ? " · " + change.title : ""),
    change.outdated ? h("p.tf-warn", {}, t("flow.outdated")) : h("strong", {}, recordText(change, t)),
    change.related.length > 0 && h("div.tf-related", {},
      h("span", {}, t("flow.related")),
      h("ul", {}, change.related.map(r => h("li", {}, r.title, " · ", recordText(r, t))))),
    h("span.tf-before", {}, t("flow.keep")));
}

export function taskFlow(round, jump) {
  const blocked = round.spec?.blockedStep && h("div.tf-blocked", {}, t("receipt.blocked"), " · ", round.spec.blockedStep);
  if (!round.flow) return blocked || null;
  const { task, decisions, total, amendments = [], outdated = [] } = round.flow;
  const old = new Set(amendments.map(change => change.decision));
  const rows = decisions.filter(d => !old.has(d.id));
  const urgent = [], matches = [], earlier = [];
  for (const row of rows) {
    const o = row.outcome;
    if (!jump || (row.flag && row.flag !== "delegate") || row.plan === "revise") earlier.push(row);
    else if (o?.status === "met" && o.check && o.target && !o.gap && !row.before) matches.push(row);
    else urgent.push(row);
  }
  const priority = r => r.outcome?.status === "changed" ? 0 : r.outcome?.status === "open" ? 1 : r.outcome ? 2 : 3;
  urgent.sort((a, b) => priority(a) - priority(b));
  const group = (name, list, target) => list.length > 0 && h("details.tf-more", { dataset: { group: name } },
    h("summary", {}, t(name), " · ", list.length),
    list.map(row => report(row, target, round.mode)));
  return h("section.task-flow", { "aria-label": t("flow.task") },
    blocked,
    task && h("div.tf-title", {}, h("span", {}, t("flow.task"), " · "), task),
    amendments.map(previous),
    outdated.length > 0 && (["review", "visual"].includes(round.mode) ? outdatedVerdictNotice() : h("p.tf-warn", {}, t("flow.outdated"))),
    urgent.map(row => report(row, jump, round.mode)),
    group("flow.matched", matches, jump),
    group("flow.answers", earlier),
    total > decisions.length && h("p", {}, t("flow.older")));
}

export function liveTaskFlow(round, jump, onOutdated) {
  const el = taskFlow(round, jump);
  let base = round.flow;
  let rendered = JSON.stringify(base);
  const opened = new Map();
  function paint(flow) {
    if (!base || !flow) return;
    const key = JSON.stringify(flow);
    if (rendered === key) return;
    rendered = key;
    const focus = el.contains(document.activeElement) ? document.activeElement : null;
    const decision = focus?.closest(".tf-row")?.dataset.decision;
    const group = focus?.closest(".tf-more")?.dataset.group;
    for (const details of el.querySelectorAll(".tf-more")) opened.set(details.dataset.group, details.open);
    const next = taskFlow({ ...round, flow }, jump);
    for (const details of next.querySelectorAll(".tf-more")) details.open = Boolean(opened.get(details.dataset.group));
    el.replaceChildren(...next.childNodes);
    if (focus) {
      const row = [...el.querySelectorAll(".tf-row")].find(row => row.dataset.decision === decision);
      const folded = row?.closest(".tf-more:not([open])");
      const button = folded ? folded.querySelector("summary") : row?.querySelector("button");
      const summary = [...el.querySelectorAll(".tf-more")].find(details => details.dataset.group === group)?.querySelector("summary");
      (button || summary || el.querySelector(".tf-outdated"))?.focus({ preventScroll: true });
    }
  }
  return {
    el,
    get outdated() { return Boolean(base?.outdated?.length); },
    setFlow(next) {
      if (!base || !next) return;
      const changed = Boolean(base.outdated?.length) !== Boolean(next.outdated?.length);
      base = next;
      paint(base);
      if (changed) onOutdated?.();
    },
    watchJournal(refresh) {
      if (!round.spec.outcomes?.length) return () => {};
      let answered;
      return onEvent("state", ({ history }) => {
        const latest = history.filter(e => e.id !== round.id && e.status === "answered" && (!e.project || e.project === round.project)).map(e => e.id).join(" ");
        if (latest === answered) return;
        answered = latest;
        refresh();
      });
    },
    setEvidence(evidence) {
      if (!base || !round.spec.outcomes?.length) return;
      const outcomes = new Map(outcomeEvidence(round.spec, evidence).map(row => [row.decision, row]));
      const decisions = base.decisions.map(row => {
        const outcome = outcomes.get(row.id);
        return outcome ? { ...row, outcome, before: previousResult(row.previousOutcome, outcome) } : row;
      });
      paint({ ...base, decisions });
    },
  };
}
