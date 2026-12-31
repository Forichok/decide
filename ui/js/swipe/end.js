// end.js — what the deck shows when no card is left (the agent is thinking, digging, has no more
// questions, or the deck is empty), the closing note, and the "finish?" dialog. One set of
// controls per state: the buttons live in the end card, never again under it.

import { briefGroups } from "../brief.js";
import { h, icon } from "../dom.js";
import { t } from "../i18n.js";
import { mdInline } from "../md.js";
import { openModal } from "../overlays.js";
import { sigOf } from "../states.js";
import { answerText } from "./card.js";

export function endCard(s) {
  const { deck } = s;
  const enough = () => h("button.btn.ghost.sw-stop", { type: "button", "aria-haspopup": "dialog", onclick: s.finish, html: `${t("sw.enough")}<kbd>Esc</kbd>` });
  if (deck.done) {
    return h(
      "div.sw-end.done",
      {},
      h("div.ring", { html: icon("check") }),
      h("h2", {}, t("sw.doneTitle")),
      h("p", {}, t("sw.doneSub", deck.confidence)),
      noteBox(s),
      h(
        "div.sw-end-actions",
        {},
        deeperBtn(s),
        h("button.btn.primary", { type: "button", "aria-haspopup": "dialog", "data-autofocus": "", onclick: s.finish, html: `${t("sw.finish")}<kbd>↵</kbd>` }),
      ),
    );
  }
  if (s.server.digging || s.digging) {
    return h("div.sw-end", {}, h("div.sw-spinner"), h("h2", {}, t(s.listening ? "sw.digTitle" : "sw.digQueued")), h("p", {}, t(s.listening ? "sw.digSub" : "sw.digQueuedSub")), enough());
  }
  if (s.server.thinking) {
    return h("div.sw-end", {}, h("div.sw-spinner"), h("h2", {}, t("sw.waitTitle")), h("p", {}, t("sw.waitSub")), enough());
  }
  return h(
    "div.sw-end",
    {},
    h("div.ring.away", { html: icon("history") }),
    h("h2", {}, t("sw.emptyTitle")),
    h("p", {}, t(s.listening ? "sw.emptySub" : "sw.emptyAway")),
    enough(),
  );
}

// The closing note: free text that goes into the result and the brief, or with "Dig deeper" tells the agent where to dig.
export function noteBox(s, { review = false } = {}) {
  const input = h("textarea.sw-ask-input.sw-note-input", {
    rows: 2,
    maxlength: 4000,
    placeholder: t(review ? "sw.finishNotePlaceholder" : "sw.notePlaceholder"),
    "aria-label": t("sw.note"),
    oninput: () => {
      s.note = input.value;
      for (const other of document.querySelectorAll(".sw-note-input")) if (other !== input) other.value = s.note;
      s.persist();
    },
  });
  input.value = s.note;
  return h("label.sw-note", {}, h("span.sw-note-label", { html: `${icon("note")}${t("sw.note")}` }), input, !review && h("span.sw-ask-hint", {}, t("sw.noteHint")));
}

export const deeperBtn = (s, after) =>
  h("button.btn.ghost.sw-deeper", { type: "button", title: t("sw.deeperTitle"), onclick: () => (after?.(), s.dig()), html: `${icon("spark")}${t("sw.deeper")}` });

const plainTitle = (title) => h("span", { html: mdInline(title) }).textContent;

export function finishPreview(s) {
  const { brief, goal, glossary } = s.deck;
  const answers = s.answers();
  const decisions = [];
  const skips = [];
  let left = 0;
  for (const card of s.deck.cards) {
    if (Object.hasOwn(s.deck.ghosts || {}, card.id)) continue;
    const answer = answers[card.id];
    if (!answer) left++;
    else if (answer.side === "skip") skips.push({ id: card.id, title: card.title });
    else decisions.push({ id: card.id, title: card.title, side: answer.side, text: answerText(card, answer) });
  }
  return { brief: { goal, points: brief, glossary }, decisions, skips, left };
}

function briefPreview({ goal, points, glossary }) {
  if (!goal && !points.length) return null;
  const label = t("sw.brief");
  return h("section.sw-finish-brief", { "aria-label": label },
    h("h3", {}, label),
    goal && h("div.sw-finish-goal", {}, h("span", {}, t("sw.finishGoal")), h("div", {}, goal)),
    briefGroups(points, glossary));
}

function previewSection(label, rows) {
  if (!rows.length) return null;
  return h("section.sw-finish-group", { "aria-label": label },
    h("h3", {}, label),
    h("ul", { role: "list" }, rows.map(({ title, text }) =>
      h("li", {}, h("span.sw-finish-card", {}, plainTitle(title)), text && h("div.sw-finish-answer", {}, text)))));
}

export function confirmFinish(s, trigger) {
  const ignored = new Set();
  const acceptsDraft = (entry) => ignored.has(sigOf(entry));
  const heading = h("h2.modal-title", { tabindex: "-1", "data-autofocus": "" }, t("sw.finishTitle"));
  const status = h("div.sw-finish-status", { role: "status" });
  const draftBox = h("div.sw-finish-drafts");
  const preview = h("div.sw-finish-preview");
  const note = noteBox(s, { review: true });
  const done = h("button.btn.primary", { type: "button", onclick: () => {
    if (briefSig !== reviewedBriefSig) {
      reviewedBriefSig = briefSig;
      paint();
      showRevision();
      return;
    }
    const expected = previewSig;
    act(() => s.submitFinish(expected, acceptsDraft));
  } }, t("sw.finish"));
  const back = h("button.btn.ghost", { type: "button", onclick: () => close() }, t("sw.keepGoing"));
  const deeper = deeperBtn(s, () => close());
  const modal = h("div.sw-finish", {}, heading, status, draftBox, preview, note, h("div.modal-actions", {}, back, deeper, done));
  heading.addEventListener("keydown", (e) => {
    if (e.key !== "Tab" || !e.shiftKey) return;
    e.preventDefault();
    [...modal.querySelectorAll("button:not(:disabled)")].findLast((button) => button.getClientRects().length)?.focus();
  });
  let draftSig;
  let previewSig;
  let briefSig;
  let reviewedBriefSig;
  let acting = false;
  let message = "";

  function showRevision() {
    heading.focus({ preventScroll: true });
    heading.closest(".modal").scrollTop = 0;
  }

  async function act(run) {
    if (acting) return;
    acting = true;
    message = "";
    paint();
    const outcome = await run();
    acting = false;
    if (s.refreshFinish !== paint) return;
    if (outcome === "changed") {
      reviewedBriefSig = briefSig;
      message = t("sw.finishChanged");
    } else if (outcome) message = t("sw.finishFailed");
    paint();
    if (outcome === "changed") showRevision();
    else if (outcome || !modal.contains(document.activeElement)) heading.focus({ preventScroll: true });
  }

  function paint() {
    const entry = s.finishDrafts().find((draft) => !acceptsDraft(draft));
    const snapshot = finishPreview(s);
    briefSig = sigOf(snapshot.brief);
    if (reviewedBriefSig === undefined || entry) reviewedBriefSig = briefSig;
    const nextPreview = sigOf(snapshot);
    if (nextPreview !== previewSig) {
      if (previewSig && !acting) message = t("sw.finishChanged");
      previewSig = nextPreview;
      const { brief, decisions, skips, left } = snapshot;
      preview.replaceChildren(
        ...[
          h("p.sw-finish-summary", {}, t("sw.finishSub", decisions.length, left)),
          briefPreview(brief),
          previewSection(t("sw.kind.decision"), decisions),
          previewSection(t("sw.finishSkips", skips.length), skips),
        ].filter(Boolean),
      );
    }

    const nextDraft = sigOf(entry);
    if (nextDraft !== draftSig) {
      const hadFocus = draftBox.contains(document.activeElement);
      draftSig = nextDraft;
      draftBox.replaceChildren();
      if (entry) {
        const isAnswer = entry.kind === "own";
        const title = h("h3", {}, t(isAnswer ? "sw.finishAnswerDraft" : "sw.finishQuestionDraft"));
        const returnBtn = h("button.btn", { type: "button", onclick: () => { close(); s.resumeDraft(entry); } }, t("sw.finishReturnDraft"));
        const saveBtn = h("button.btn.primary", { type: "button", "data-save-draft": "", onclick: () => act(() => s.saveFinishDraft(entry)) }, t("sw.finishSaveDraft"));
        const ignoreBtn = h("button.btn.ghost", { type: "button", onclick: () => {
          ignored.add(nextDraft);
          paint();
          heading.focus({ preventScroll: true });
        } }, t(entry.current ? "sw.finishKeepAnswer" : "sw.finishIgnoreDraft"));
        draftBox.append(h("div.sw-finish-draft-content", {}, title,
          h("div.sw-finish-card", {}, plainTitle(entry.title)),
          entry.current && h("div.sw-finish-current", {}, t("sw.editingAnswer"), h("div.sw-finish-answer", {}, answerText(s.byId().get(entry.id), entry.current))),
          h("div.sw-finish-answer", {}, entry.text || t("sw.finishBlankDraft")),
          !entry.available && h("p", {}, t("sw.finishUnavailable")),
          h("div.sw-finish-draft-actions", {}, entry.available && returnBtn, ignoreBtn, isAnswer && entry.available && entry.text && saveBtn),
        ));
      }
      if (hadFocus) heading.focus({ preventScroll: true });
    }

    draftBox.hidden = !entry;
    preview.hidden = Boolean(entry);
    note.hidden = Boolean(entry);
    done.hidden = Boolean(entry);
    done.textContent = t(briefSig === reviewedBriefSig ? "sw.finish" : "sw.finishReviewBrief");
    deeper.hidden = Boolean(entry || s.server.digging || s.finishedElsewhere);
    for (const button of draftBox.querySelectorAll("button")) button.disabled = acting || (s.finishedElsewhere && button.hasAttribute("data-save-draft"));
    done.disabled = acting || s.finishedElsewhere || s.askSending.size > 0;
    deeper.disabled = acting;
    note.querySelector("textarea").readOnly = acting;
    const nextStatus = s.finishedElsewhere ? t("sw.finishElsewhere") : acting ? t("sw.finishSaving") : message;
    if (status.textContent !== nextStatus) status.textContent = nextStatus;
  }

  const close = openModal(modal, { wide: true, onClose: () => {
    s.refreshFinish = null;
    s.closeFinish = null;
    if (trigger?.getClientRects().length) trigger.focus({ preventScroll: true });
    else if (document.activeElement === document.body) s.focusFinishFallback();
  } });
  s.refreshFinish = paint;
  s.closeFinish = close;
  paint();
}
