// done.js — the screen after Done: what happened to the answers, the next round, and the answers
// themselves as a readable summary (question → answer in words, notes, files), not the raw digest.

import { receipt } from "./receipt.js";
import { h, icon } from "./dom.js";
import { t } from "./i18n.js";
import { mdInline } from "./md.js";
import { credit, eyebrow, journalPanel, pasteLine } from "./header.js";
import { visualSummary } from "./visual/index.js";
import { answerIssues, issueCards, issueCollection } from "./issues/index.js";
import { summarize } from "./summary.js";
import { doneActions } from "./actions.js";
import { ruleButtons } from "./settings.js";
import { play } from "./motion.js";

const words = () => ({
  t,
  explain: t("sum.explain"),
  skip: t("sum.skip"),
  delegate: t("sum.delegate"),
  autoSkip: t("sum.autoSkip"),
  autoDelegate: t("sum.autoDelegate"),
  against: (recs) => t("sum.against", recs),
  own: (text) => t("sum.own", text),
  later: (revisit) => t("sum.later", revisit),
  none: t("sum.none"),
  condition: (text) => t("sum.condition", text),
});

function summaryCard(spec, result, env = {}) {
  if (!result || result.cancelled || result.dismissed) return null;
  if (spec?.browse) {
    const body = h("div.browse-archive");
    return h("details.sum", {
      ontoggle: e => {
        if (!e.currentTarget.open) return;
        env.stay?.();
        if (!body.hasChildNodes()) body.append(issueCollection());
      },
    }, h("summary", {}, spec.title, " · ", t("browse.count", spec.issues.length)), body);
  }
  if (result.mode === "swipe") return swipeSummary(spec, result);
  if (result.mode === "visual") return visualSummary(result, spec, env.stay);
  if (result.mode === "review") return reviewCard(result, env);
  const s = spec ? summarize(spec, result, words()) : { rows: [], comment: result.comment || "", leftOut: [], commentFiles: [] };
  const questions = new Map((spec?.questions || []).map(q => [q.id, q]));
  const rows = s.rows.map((r) =>
    h(
      "li.sum-row",
      {},
      h("div.sum-q", { html: mdInline(r.title) }),
      h("div.sum-a", {}, r.answer, r.recommended && h("span.sum-rec", {}, t("sum.recommended"))),
      issueCards(answerIssues(questions.get(r.id), result.answers[r.id]), { compact: true }),
      r.note && h("div.sum-note", { html: icon("pen") }, h("span", {}, r.note)),
      r.files.length > 0 && h("div.sum-files", { html: icon("clip") }, h("span", {}, r.files.join(", "))),
      r.pins.map((p) => h("div.sum-files", { html: icon("pointer") }, h("span", {}, `${p.file}: ${p.text}`))),
      !env.offline && questions.get(r.id)?.type !== "plan" && ruleButtons(env.project, r),
    ),
  );
  const raw = result.digest && h("details.sum-raw", {}, h("summary", {}, t("sum.raw")), h("pre.done-digest", {}, result.digest));
  if (!rows.length && !s.comment && !raw) return null;
  return h(
    "section.sum",
    {},
    h("h3.sum-h", {}, t("sum.title")),
    rows.length ? h("ol.sum-list", {}, rows) : h("p.sum-empty", {}, t("sum.empty")),
    s.comment && h("div.sum-comment", {}, h("div.sum-label", {}, t("sum.comment")), h("p", {}, s.comment)),
    s.commentFiles.length > 0 && h("div.sum-files", { html: icon("clip") }, h("span", {}, s.commentFiles.join(", "))),
    s.leftOut.length > 0 && h("div.sum-comment", {}, h("div.sum-label", {}, t("sum.leftOut", s.leftOut.length)), h("p", {}, s.leftOut.join("; "))),
    raw,
  );
}

function swipeSummary(spec, result) {
  const cards = new Map((spec?.cards || []).map((card) => [card.id, card]));
  const rows = Object.entries(result.answers || {}).map(([id, answer]) => {
    const card = cards.get(id);
    return h("li.sum-row", {},
      h("div.sum-q", { html: mdInline(card?.title || id) }),
      issueCards(answer, { compact: true }),
      h("div.sum-a", {}, answer.side === "skip" ? t("sum.skip") : answer.label,
        card?.recommended === answer.side && h("span.sum-rec", {}, t("sum.recommended"))),
    );
  });
  return [
    h("section.sum", {},
      h("h3.sum-h", {}, t("sum.title")),
      rows.length ? h("ol.sum-list", {}, rows) : h("p.sum-empty", {}, t("sum.empty")),
      result.note && h("div.sum-comment", {}, h("div.sum-label", {}, t("sum.comment")), h("p", {}, result.note)),
      result.digest && h("details.sum-raw", {}, h("summary", {}, t("sum.raw")), h("pre.done-digest", {}, result.digest)),
    ),
    result.brief?.length > 0 && h("section.sum", {},
      h("h3.sum-h", {}, t("sum.brief")),
      h("ul.done-brief", {}, result.brief.map((b) => h(`li.sw-item.k-${b.kind}`, {}, b.text, issueCards(b, { compact: true })))),
    ),
  ];
}

// A code review's result: the verdict, how much was read, and every comment where it was left.
function reviewCard(result, env) {
  const where = (c) => `${c.file || c.hunk}${Number.isInteger(c.line) ? `:${c.line}` : ""}`;
  const comments = result.comments || [];
  const outstanding = (result.resolved ?? []).filter(row => {
    if (row.owner === "notFixed") return true;
    if (row.owner || result.verdict !== "return") return false;
    return row.required ?? (["fix", "decision"].includes(row.kind) || (row.kind === "finding" && Boolean(row.how)));
  });
  const findingsToFix = (result.reviewers?.findings ?? []).filter(f => f.decision === "fix");
  return h(
    "section.sum",
    {},
    h("h3.sum-h", {}, t("cr.done.title")),
    issueCards({ issueRefs: [...new Set((env.spec?.chapters ?? []).flatMap(c => c.issueRefs ?? []))]
      .filter(id => !env.spec?.issueRefs?.includes(id)) }, { compact: true }),
    result.range?.head && h("p.cr-sum-commit", {}, t("cr.commit", result.range.head.slice(0, 7), result.range.headRef || "HEAD")),
    result.previous && h("p.cr-sum-commit.cr-followup-done", {}, t("cr.followup.done", result.previous.round)),
    result.verdict && h(`span.cr-sum-verdict.${result.verdict}`, {}, t(`cr.done.${result.verdict}`)),
    h("p.cr-sum-line", {}, t("cr.done.read", result.read?.length ?? 0, (result.read?.length ?? 0) + (result.unread?.length ?? 0))),
    result.note && h("div.sum-comment", {}, h("div.sum-label", {}, t("cr.done.note")), h("p", {}, result.note)),
    result.decisions?.length > 0 && h("div.sum-comment", {}, h("h4", {}, t("cr.decisions")),
      h("ul", {}, result.decisions.map(d => h("li", {}, d.question, " — ", d.label ?? t("cr.done.noAnswer"))))),
    findingsToFix.length > 0 && h("div.sum-comment", {}, h("h4", {}, t("cr.kind.fix")),
      h("ul", {}, findingsToFix.map(f => h("li", {}, f.text)))),
    outstanding.length > 0 && h("div.sum-comment", {}, h("h4", {}, t("cr.done.outstanding")),
      h("ul", {}, outstanding.map(row => h("li", {}, row.original.text)))),
    comments.length > 0 &&
      h(
        "ul.cr-sum-list",
        {},
        comments.map((c) =>
          h(
            `li.cr-cm.${c.kind}`,
            {},
            h("div.cr-cm-top", {}, h(`span.cr-kind.${c.kind}`, {}, t(`cr.kind.${c.kind}`)), h("span.cr-sum-where", {}, where(c)), c.kind === "question" && h("span.who", {}, t(c.reply ? "cr.done.answered" : "cr.done.open"))),
            h("p.cr-cm-text", {}, c.text),
          ),
        ),
      ),
    result.digest && h("details.sum-raw", {}, h("summary"), h("pre.done-digest", {}, result.digest)),
  );
}

const REVIEW_STATES = ["sent", "handing", "saved"];

const setText = (el, text) => { if (el.textContent !== text) el.textContent = text; };

export function mountDone(result, env) {
  const cancelled = result?.cancelled || result?.dismissed;
  const browsed = !cancelled && env.spec?.browse;
  const reviewed = ["review", "visual"].includes(result?.mode);
  const approved = result?.verdict === "approve" &&
    !result.comments?.some(c => c.kind === "fix") &&
    !result.reviewers?.findings?.some(f => f.decision === "fix") &&
    !result.decisions?.some(d => d.answer === "no") &&
    !result.resolved?.some(r => r.owner === "notFixed");
  const unsettled = env.spec?.questions?.some(q => {
    const answer = result?.answers?.[q.id];
    if (q.amends) return !answer?.text || answer.flag || answer.auto;
    return q.type === "plan" && (answer?.planAction !== "approve" || answer.flag);
  });
  const actions = !env.offline && !cancelled && env.currentId && !reviewed && !unsettled && !browsed && doneActions(env.currentId);
  const ring = h("div.ring");
  const title = h("h2");
  const subtitle = h("p.done-sub");
  const deliveryStatus = !env.offline && !cancelled && !browsed && receipt(env.delivery);
  const reviewNext = reviewed && h("p.cr-done-next", { hidden: true }, t(approved ? "cr.done.complete" : "cr.done.agentNext"));
  const recovery = h("div.paste-line.block", {}, h("code", {}, pasteLine(env.currentId || result?.round || "")),
    h("button.btn.primary", { type: "button", onclick: env.copyNudge, html: `${icon("clip")}${t("done.copy")}` }));
  const actionSlot = document.createComment("Done actions");
  const card = h("div.done-card", { class: deliveryStatus && "with-receipt" }, ring, title, subtitle, deliveryStatus, reviewNext, actionSlot);
  if (env.offline) {
    card.append(h("div.close-row", {},
      !cancelled && h("button.btn.primary", { type: "button", onclick: env.download, html: `${icon("download")}${t("done.downloadAgain")}` }),
      h("button.btn", { type: "button", onclick: env.reopen, html: `${icon("pen")}${t("done.change")}` })));
  }
  const updateActions = env.offline ? null : onlineActions(actionSlot, env);
  const summary = summaryCard(env.spec, result, env);
  const rawLabel = result?.mode === "review" && summary?.querySelector(".sum-raw summary");
  const el = h(
    "section.done-view",
    {},
    eyebrow(env),
    card,
    !browsed && issueCards(env.spec, { compact: true }),
    summary,
    actions,
    !env.offline && journalPanel({ skip: env.currentId, project: env.project }),
    credit(),
  );
  let state;
  return {
    el,
    get canSaveAdr() { return actions && !actions.hidden; },
    update(current) {
      if (actions) actions.hidden = current.delivery?.canSaveAdr === false;
      const { delivered = true, listening = false } = current.delivery || {};
      const nextState = cancelled ? "cancelled" : current.offline ? "file" : delivered ? "sent" : reviewed ? "saved" : listening ? "handing" : "saved";
      if (state !== nextState) {
        state = nextState;
        ring.className = { cancelled: "ring cancel", sent: "ring arrived", handing: "ring handing", saved: "ring saved", file: "ring arrived" }[state];
        ring.innerHTML = icon(cancelled ? "x" : state === "sent" ? "check" : state === "saved" ? "alert" : "arrow");
        play(ring, [{ scale: ".78", opacity: .35 }, { scale: "1.045", offset: .62 }, { scale: "1", opacity: 1 }], { duration: 355 });
        const key = reviewed && REVIEW_STATES.includes(state) ? `cr.done.${state}` : `done.${state}`;
        title.textContent = t(browsed ? "browse.closed" : key);
        subtitle.textContent = browsed ? t("browse.closedSub") : state === "file" ? t("done.fileSub", result.file) : t(`${key}Sub`);
        if (reviewNext) reviewNext.hidden = state !== "sent";
        if (state === "saved") actionSlot.before(recovery);
        else recovery.remove();
        if (rawLabel) setText(rawLabel, t(delivered ? "sum.raw" : "cr.done.rawPending"));
      }
      if (deliveryStatus) deliveryStatus.update(current.delivery);
      updateActions?.(current, state, reviewed);
    },
  };
}

function onlineActions(slot, env) {
  let action, notice, nextId;
  const label = document.createTextNode("");
  const next = h("button.btn.primary", { type: "button", onclick: () => env.switchTo(nextId), html: icon("arrow") });
  next.prepend(label);
  const nextRow = h("div.next-row", {}, next);
  const close = h("button.btn", { type: "button", onclick: env.closeTab, html: `${icon("x")}${t("done.close")}` });
  const closeRow = h("div.close-row", {}, close);
  const handing = h("div.waiting", {}, h("span.pulse"), t("done.handingWait"));
  const disconnected = h("div.waiting", {}, t("done.gone"));
  const waiting = h("div.waiting", {}, h("span.pulse"), t("done.waiting"));
  const failed = h("div.waiting", {}, t("done.closeFailed"));
  const count = h("span.next-count");
  const stay = h("button.link-btn", { type: "button", onclick: env.stay, "data-done-stay": "" }, t("done.stay"));

  return (current, state, reviewed) => {
    const round = current.nextRound;
    const reviewFinished = reviewed && state === "sent";
    const canClose = state === "sent" || state === "cancelled";
    const closer = current.connected || reviewFinished ? closeRow : disconnected;
    const row = round ? nextRow : state === "handing" ? handing : canClose ? closer : null;
    if (round) {
      nextId = round.id;
      const title = t("done.next", round.title);
      if (label.data !== title) label.data = title;
    }
    if (action !== row) {
      action?.remove();
      action = row;
      if (action) slot.after(action);
    }
    const advancing = typeof current.advance === "number" && (row === nextRow || row === closeRow && !current.closing);
    if (advancing) {
      setText(count, t(row === nextRow ? "done.advance" : "done.closeIn", current.advance));
      if (count.parentNode !== row) {
        if (row === nextRow) next.after(count, stay);
        else close.before(count, stay);
      }
    } else {
      count.remove();
      stay.remove();
    }
    const closeMessage = current.closing === "failed" ? failed : !advancing && !reviewFinished ? waiting : null;
    const message = row === closeRow ? closeMessage : null;
    if (notice !== message) {
      notice?.remove();
      notice = message;
      if (notice) close.before(notice);
    }
  };
}
