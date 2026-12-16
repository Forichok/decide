// A pass through the changes. Moving advances a local cursor only. Answers, reviewer
// decisions and chapter marks still belong to the reader, coverage to the viewport.
import { h, iconEl } from "../dom.js";
import { t } from "../i18n.js";
import { mdInline } from "../md.js";
import { answerOf, decisionsOf } from "./decisions.js";
import { markOf, resolutionsOf } from "./resolved.js";
import { decisionOf, sortedFindings } from "./reviewers.js";
import { collectRisks } from "./risks.js";

export function renderRoute(s) {
  const findings = sortedFindings(s).map(f => ({
    kind: "finding", text: f.text, label: t(`cr.route.${f.severity}`), severity: f.severity,
    pending: () => !decisionOf(s, f),
    go: () => f.anchor ? s.goFinding(f) : s.goReviewers(f.id),
  }));
  const replies = resolutionsOf(s).map(r => ({
    kind: "reply", text: r.original.text, label: t("cr.route.reply"),
    pending: () => !markOf(s, r.ref),
    go: () => r.anchor ? s.goResolution(r) : s.goReport("resolved", r.ref),
  }));
  const decisions = decisionsOf(s).map(d => ({
    kind: "decision", text: d.question, label: t("cr.placeKind.decision"),
    pending: () => !answerOf(s, d),
    go: () => s.goPlace(d.chapter, d.index),
  }));
  // A risk may have no location, or several risks may point to the same chapter.
  const rank = { high: 0, medium: 1, low: 2 };
  const unread = id => !Object.hasOwn(s.rv.read, id);
  // Report-only risks have no chapter mark. Offer each once per visit to the review.
  const visited = new Set();
  const risks = collectRisks(s.spec, s.rv.chapters).map((r, i) => ({
    kind: "risk", text: r.what, label: t(`cr.risk.${r.level}`), severity: r.level, chapter: r.chapter,
    pending: () => r.chapter ? unread(r.chapter) : !visited.has(i),
    go: () => {
      s.goRisk(r, i);
      if (!r.chapter) visited.add(i);
    },
  })).sort((a, b) => rank[a.severity] - rank[b.severity]);
  const chapters = s.spec.chapters.filter(c => !risks.some(r => r.chapter === c.id)).map(c => ({
    kind: "chapter", label: t("cr.rail"), text: c.title,
    pending: () => unread(c.id),
    go: () => s.go(`ch:${c.id}`),
  }));
  const order = [
    ...findings.filter(f => f.severity === "blocking"), ...replies, ...decisions,
    ...findings.filter(f => f.severity !== "blocking"), ...risks, ...chapters,
  ];
  let cursor = -1;
  let target;
  const jump = () => {
    if (!target) return;
    const item = target;
    cursor = order.indexOf(item);
    item.go();
    paint();
  };
  const label = h("span");
  const detail = h("span.cr-route-text");
  const preview = h("button.cr-route", { type: "button", onclick: jump }, label, detail, iconEl("arrow"));
  const caption = h("span");
  const next = h("button.btn.cr-next", { type: "button", onclick: jump, "aria-keyshortcuts": "N" }, caption, iconEl("arrow"));
  function paint() {
    // When the reader skips a question, offer it again after the other open items.
    const pending = [...order.slice(cursor + 1), ...order.slice(0, cursor + 1)].filter(item => item.pending());
    const item = pending[0];
    if (item === target && item) return;
    target = item;
    next.hidden = !item;
    preview.hidden = !item || item.kind === "chapter";
    if (!item) return;
    preview.dataset.level = item.severity ?? "";
    label.textContent = item.label;
    // Keep links in the full report. The preview itself is a button.
    detail.textContent = h("span", { html: mdInline(item.text) }).textContent;
    caption.textContent = t(`cr.next.${item.kind}`);
    next.title = `${detail.textContent} (N)`;
  }
  return { preview, next, jump, paint };
}
