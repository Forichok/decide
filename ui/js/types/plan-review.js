// Compare the source the owner reviewed with the agent's new version. All plan text stays literal.
import { h, iconEl } from "../dom.js";
import { diffStats } from "../diff.js";
import { missingLines, planRows, wordChange } from "./plan-changes.js";
import { insertion, planHeading, planSection } from "../record-text.js";

export function locationOf(text, edit, t) {
  const lines = text.slice(0, edit.start).split(/\r\n?|\n/);
  return t("plan.at", lines.length, lines.at(-1).length + 1);
}

export function context(text, edit, t) {
  const { start, end, quote } = edit;
  const before = text.slice(0, start).split(/\r\n?|\n/);
  const prefix = before.at(-1);
  const suffix = text.slice(end).split(/\r\n?|\n/, 1)[0];
  const heading = planHeading(text, start);
  const left = prefix.length > 72 ? "…" + prefix.slice(-72) : prefix;
  const right = suffix.length > 72 ? suffix.slice(0, 72) + "…" : suffix;
  return h("div.plan-context", {}, h("span.plan-at", {}, heading && [h("strong", {}, heading), " · "], locationOf(text, edit, t)),
    h("div.plan-quote", { dir: "auto" }, left, h("mark", {}, quote), right));
}

export function suggestion(text, e, t) {
  const inserted = insertion(e);
  if (inserted?.text.trim()) return [
    h("div.plan-at", {}, t(inserted.side === "before" ? "plan.beforeLine" : "plan.afterLine",
      text.slice(0, e.start).split(/\r\n?|\n/).length)),
    h("div.plan-replace", {}, h("ins", { dir: "auto" }, inserted.text.replace(/^[-*+] /gm, ""))),
    e.comment && h("div.plan-comment", {}, e.comment),
  ];
  return [
    context(text, e, t),
    e.replacement === "" ? h("div.plan-removal", {}, t("plan.delete"))
      : e.replacement != null && h("div.plan-replace", {}, h("span", {}, t("plan.replacement")), h("ins", { dir: "auto" }, e.replacement)),
    e.comment && h("div.plan-comment", {}, e.comment),
  ];
}

function changes(text, base, rows, t) {
  const { added, removed } = diffStats(rows);
  if (!added && !removed) return h("div.plan-notice", {}, t(text === base.text ? "plan.same" : "plan.endings"));
  const body = h("div.plan-diff", { tabindex: "0", role: "region", "aria-label": t("plan.changes") });
  // Only changed lines, each carrying the line number on its own side. Group adjacent lines to
  // keep long insertions and deletions cheap even for a plan that uses all 64000 characters.
  let run;
  const flush = () => {
    if (!run) return;
    body.append(h(`div.plan-${run.kind}`, {}, run.lines.join("\n")));
  };
  const show = (kind, side, sign) => {
    if (!run || run.kind !== kind || side.n !== run.n + 1) {
      flush();
      run = { kind, lines: [] };
    }
    run.n = side.n;
    run.lines.push(`${sign} ${side.n}  ${side.text}`);
  };
  for (const row of rows) {
    if (row.type === "same") continue;
    if (row.left) show("del", row.left, "−");
    if (row.right) show("add", row.right, "+");
  }
  flush();
  return h("details.plan-changes.plan-details", {},
    h("summary", {}, iconEl("right"), t("plan.fullDiff"), h("span.plan-total.plan-stats", {},
      h("span", {}, "−" + removed), h("span", {}, "+" + added))),
    h("div.plan-hint", {}, t("plan.diff", base.round, removed, added)), body);
}

// A replacement elsewhere, or the absence of the old text, is not evidence that this edit was made.
// Even an exact match is only a comparison of text. It cannot verify the promised behavior.
export function evidence(before, after, e) {
  const repeated = (s, piece) => s.indexOf(piece) !== s.lastIndexOf(piece);
  if (repeated(before, e.quote) || repeated(after, e.quote)) return "repeated";
  if (e.replacement) {
    if (repeated(after, e.replacement)) return "repeated";
    // Include a line on either side. An identical rule can live under a different heading.
    const prefix = before.slice(0, e.start).split("\n").slice(-2).join("\n");
    const suffix = before.slice(e.end).split("\n", 2).join("\n");
    const expected = prefix + e.replacement + suffix;
    const section = planSection(before, e.start);
    const sameSection = at => section !== null && section === planSection(after, at);
    const containsLine = (s, line) => `\n${s}\n`.includes(`\n${line}\n`);
    if (containsLine(after, expected) && sameSection(after.indexOf(expected) + prefix.length)
        && !containsLine(before, expected)
        && !containsLine(after, prefix + e.quote + suffix)) return "matches";
    // A neighbouring deletion can break the wider match. Require the exact
    // replacement line under the same unique heading before relaxing it.
    if (!/[\r\n]/.test(e.quote + e.replacement)) {
      const first = before.slice(0, e.start).split(/\r\n?|\n/).at(-1);
      const last = before.slice(e.end).split(/\r\n?|\n/, 1)[0];
      const line = first + e.replacement + last;
      const at = after.indexOf(line);
      if (section && !before.includes(line) && at >= 0 && sameSection(at)
          && containsLine(after.replace(/\r\n?/g, "\n"), line)
          && !containsLine(after.replace(/\r\n?/g, "\n"), first + e.quote + last)) return "matches";
    }
  }
  if (!after.includes(e.quote)) return "missing";
  return e.replacement != null ? "unchanged" : "pending";
}

// Echo the actual omission in the final confirmation, even when the owner
// reached it by keyboard without scrolling back through the comparison.
export function approvalText(plan, t, lost) {
  if (!plan?.base?.text) return t("plan.approved");
  lost ??= missingLines(plan.base, plan.text);
  if (!lost.length) return t("plan.approved");
  const lines = lost.map(item => item.line.replace(/^[-*+] /gm, "")).join("\n").split(/\r\n?|\n/);
  const quotes = lines.slice(0, 3).map(line => {
    const chars = Array.from(line.trim());
    return chars.length > 200 ? chars.slice(0, 199).join("") + "…" : line.trim();
  });
  return t("plan.without", quotes, Math.max(0, lines.length - quotes.length));
}

// The compact version shows only literal changes in the two sources. Claims by
// the agent and the full comparison are available even if a line was moved.
function highlights(rows, lost, t, restore) {
  const warnings = lost.map(item => {
    const button = item.restore && h("button.plan-restore", {
      type: "button", onclick: () => restore(item.restore),
    }, iconEl("undo"), h("span.plan-restore-text", {}, t("plan.restore")));
    if (button) button.proposal = item.restore;
    return h("div.plan-loss", {},
      h("div.plan-loss-label", {}, iconEl("alert"), t("plan.removedAt", item.number)),
      h("div.plan-missing", { dir:"auto" }, item.line.replace(/^[-*+] /gm, "")), button);
  });
  const changed = rows.filter(r => r.type === "mod" || r.type === "add");
  const show = row => {
    const old = row.left?.text || "", fresh = row.right.text;
    const { prefix, suffix, removed, added } = wordChange(old, fresh);
    const delta = [
      removed && h("del", {}, removed),
      added && removed && h("span.plan-arrow", {}, " → "),
      added && h("ins", {}, added),
    ];
    const pair = removed && added && removed.length + added.length <= 16;
    return h("div.plan-change", {},
      h("div.plan-line", {}, t("plan.line", row.right.n)),
      h("div.plan-sentence", { dir:"auto" }, prefix.replace(/^[-*+] /, ""),
        pair ? h("span.plan-pair", {}, delta) : delta, suffix));
  };
  return [
    warnings.slice(0, 3),
    warnings.length > 3 && h("details.plan-details", {},
      h("summary", {}, iconEl("right"), t("plan.moreRemoved", warnings.length - 3)), warnings.slice(3)),
    changed.slice(0, 3).map(show),
    changed.length > 3 && h("span.plan-hint", {}, t("plan.moreChanges", changed.length - 3)),
  ];
}

export function review(plan, t, restore) {
  const { previous, base, text, replies = [] } = plan;
  if (!previous) return null;
  if (base?.round !== previous || typeof base.text !== "string" || !Array.isArray(base.edits)) {
    return h("div.plan-notice", {}, t("plan.noBase"));
  }
  const byId = new Map(replies.map(r => [r.id, r]));
  const items = base.edits.map(e => {
    const reply = byId.get(e.id);
    const proof = evidence(base.text, text, e);
    const matched = proof === "matches" && reply?.status === "addressed" && !e.comment;
    byId.delete(e.id);
    return h("li", { dataset: { edit: e.id } },
      h("div.plan-state", { class: matched ? "plan-match" : "plan-open" },
        matched ? t("plan.matches") : t("plan.open")),
      suggestion(base.text, e, t),
      h("div.plan-agent", {}, reply ? [h("strong", {}, t(`plan.agent.${reply.status}`)), " · ", reply.detail] : t("plan.noReply")),
      !matched && h("div.plan-hint", {}, t(`plan.${proof}`)));
  });
  const rows = planRows(base.text, text, base.edits);
  const lost = missingLines(base, text, rows);
  const openCount = items.filter(item => item.querySelector(".plan-open")).length;
  const panel = h("aside.plan-review", { "aria-label": t("plan.check") },
    h("div.plan-review-title", {}, t("plan.check"), iconEl("comparison")),
    highlights(rows, lost, t, restore),
    items.length === 1 && replies.length === 1 && h("div.plan-reply-lead", {},
      h("strong", {}, t("plan.agent." + replies[0].status)), " · ", replies[0].detail),
    h("div.plan-inspect", {},
      items.length > 0 && h("details.plan-details.plan-remarks", { open: items.length > 1 },
        h("summary", {}, iconEl("right"), t("plan.responses", items.length),
          h("span.plan-total", { class: openCount ? "plan-open" : "plan-match" },
            openCount ? t("plan.stillOpen", openCount) : t("plan.matches"))),
        h("div.plan-hint", {}, t("plan.claims")),
        h("ol.plan-replies", {}, items)),
      changes(text, base, rows, t)),
    byId.size > 0 && h("div.plan-notice", {}, t("plan.unbound", [...byId.keys()].join(", "))));
  const loss = lost[0];
  if (loss) panel.approvalText = approvalText(plan, t, lost);
  if (loss) panel.approvalLabel = lost.length === 1 && !/[\n\r]/.test(loss.line)
    ? t("plan.approveMissing", loss.number) : t("plan.approveDeletions");
  return panel;
}
