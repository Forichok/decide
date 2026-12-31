// overlays.js — modal shell, image lightbox, review-before-send, keyboard help,
// cancel confirmation and the toast.

import { play, showLayer, dismissLayer } from "./motion.js";
import { h, icon, $ } from "./dom.js";
import { shortcut, t } from "./i18n.js";
import { mdInline } from "./md.js";
import { answerIssues, issueCards } from "./issues/index.js";
import { describe, usesRecommendation } from "./logic.js";
import { sameOrigin } from "./media.js";
import { startAnnotate } from "./annotate.js";

let closeCurrent = null;
let closeBox = null; // the open lightbox, if any

// Another view is coming (a hash change, Back): a dialog or a picture of the old one must not stay over it.
export function closeOverlays() {
  $("dialog.issue-dialog[open]")?.close();
  closeCurrent?.();
  closeBox?.();
}

export function openModal(content, { wide = false, onClose } = {}) {
  closeCurrent?.();
  const root = $("#overlay");
  const prevFocus = document.activeElement;
  const box = h(`div.modal${wide ? ".wide" : ""}`, { role: "dialog", "aria-modal": "true" }, content);
  const title = box.querySelector("h1, h2, h3, .modal-title");
  if (title) {
    title.id ||= "decide-modal-title";
    box.setAttribute("aria-labelledby", title.id);
  }
  root.replaceChildren(box);
  showLayer(root);
  document.body.classList.add("locked");
  const onKey = (e) => {
    // A native reader can sit on top of the thread or the answer summary.
    if (e.target.closest?.("dialog.issue-dialog")) return;
    if (e.key === "Tab") {
      const controls = [...box.querySelectorAll('a[href], button, input, select, textarea, summary, [tabindex]')]
        .filter(el => el.tabIndex >= 0 && !el.matches(":disabled") && el.getClientRects().length);
      const first = controls[0], last = controls.at(-1);
      const edge = e.shiftKey ? first : last;
      if (document.activeElement === edge || !box.contains(document.activeElement)) {
        e.preventDefault();
        (e.shiftKey ? last : first)?.focus();
      }
      return;
    }
    if (e.key !== "Escape") return;
    e.stopPropagation();
    close();
  };
  const onClick = (e) => {
    if (e.target === root) close();
  };
  function close() {
    if (closeCurrent !== close) return;
    dismissLayer(root);
    if (!closeBox) document.body.classList.remove("locked");
    document.removeEventListener("keydown", onKey, true);
    root.removeEventListener("click", onClick);
    closeCurrent = null;
    prevFocus?.focus?.({ preventScroll: true });
    onClose?.();
  }
  document.addEventListener("keydown", onKey, true);
  root.addEventListener("click", onClick);
  closeCurrent = close;
  // the top of a long modal stays in view; focus alone would scroll it to the button
  requestAnimationFrame(() => closeCurrent === close && (box.querySelector("[data-autofocus]") || box.querySelector("button"))?.focus({ preventScroll: true }));
  return close;
}

// A visual opened large from its zoom button (a swipe side tile, a chart, a diff).
export function openZoom(content) {
  const close = openModal(
    h("div.media-zoom-box", {}, h("div.zoom-top", {}, h("button.icon-btn", { type: "button", "aria-label": t("lb.close"), html: icon("x"), onclick: () => close() })), content),
    { wide: true },
  );
  return close;
}

export const modalOpen = () => Boolean(closeCurrent || closeBox || $("dialog.issue-dialog[open]"));

// onAnnotate(file): enables the mark-up button; annotate: open straight in drawing mode.
export function openLightbox(images, start, { onAnnotate, annotate = false, pick = null } = {}) {
  closeBox?.();
  const root = $("#lightbox");
  let i = start;
  let annotating = false;
  const img = h("img.lb-img", { alt: "", onclick: () => {
    const before = img.getBoundingClientRect();
    img.classList.toggle("zoomed");
    const after = img.getBoundingClientRect();
    if (after.width && before.width && after.width !== before.width) {
      play(img, { transformOrigin: ["0 0", "0 0"], transform: [
        `translate(${before.x - after.x}px,${before.y - after.y}px) scale(${before.width / after.width})`, "none",
      ] });
    }
  } });
  const cap = h("div.lb-cap");
  const count = h("div.lb-count");
  const open = h("a.lb-open", { target: "_blank", rel: "noopener", html: `${t("lb.original")}${icon("expand")}` });
  const pickBtn =
    pick &&
    h("button.btn.primary.sm.lb-pick", {
      type: "button",
      onclick: () => {
        pick.on();
        paintPick();
        close();
      },
    });
  const paintPick = () => {
    const on = pick.selected();
    pickBtn.innerHTML = `${icon("check")}${on ? t("lb.picked") : t("lb.pick")}`;
    pickBtn.title = pick.label || "";
  };
  const mark = onAnnotate && h("button.btn.ghost.sm.lb-mark", { type: "button", html: `${icon("pen")}${t("lb.mark")}`, onclick: () => startMarks() });
  const nav = (d) => {
    i = (i + d + images.length) % images.length;
    show();
    play(img, { opacity: [.5, 1], translate: [`${d * 14}px 0`, "0 0"] });
  };
  function show() {
    img.src = images[i].src;
    img.alt = images[i].caption || "";
    img.classList.remove("zoomed");
    cap.textContent = images[i].caption || "";
    count.textContent = images.length > 1 ? `${i + 1} / ${images.length}` : "";
    open.href = images[i].src;
    open.hidden = Boolean(images[i].noOriginal); // a drawing the frame made: its blob: link would open as a page of this origin
    if (mark) mark.hidden = !sameOrigin(images[i].src);
    if (pickBtn) paintPick();
  }
  function startMarks() {
    annotating = true;
    startAnnotate(root, images[i], {
      onDone: onAnnotate,
      toast,
      onExit: () => {
        annotating = false;
        view();
      },
    });
  }
  const multi = images.length > 1;
  const parts = [
    h("div.lb-top", {}, count, h("span.spacer"), mark, open, h("button.icon-btn.lb-x", { type: "button", "aria-label": t("lb.close"), html: icon("x"), onclick: close })),
    multi && h("button.lb-nav.prev", { type: "button", "aria-label": t("lb.prev"), html: icon("left"), onclick: () => nav(-1) }),
    h("figure.lb-stage", {}, img, cap, pickBtn && h("div.lb-pick-row", {}, pickBtn)),
    multi && h("button.lb-nav.next", { type: "button", "aria-label": t("lb.next"), html: icon("right"), onclick: () => nav(1) }),
  ];
  const view = () => {
    root.replaceChildren(...parts.filter(Boolean));
    show();
  };
  view();
  showLayer(root);
  document.body.classList.add("locked");
  const onKey = (e) => {
    if (e.key === "Escape") close();
    else if (e.key === "ArrowLeft" && multi) nav(-1);
    else if (e.key === "ArrowRight" && multi) nav(1);
    else return;
    e.preventDefault();
    e.stopPropagation();
  };
  const onClick = (e) => {
    if (!annotating && (e.target === root || e.target.classList.contains("lb-stage"))) close();
  };
  function close() {
    if (closeBox !== close) return;
    dismissLayer(root);
    if (!closeCurrent) document.body.classList.remove("locked");
    document.removeEventListener("keydown", onKey, true);
    root.removeEventListener("click", onClick);
    closeBox = null;
  }
  closeBox = close;
  document.addEventListener("keydown", onKey, true);
  root.addEventListener("click", onClick);
  if (annotate && onAnnotate && sameOrigin(images[i].src)) startMarks();
}

// What to do with unanswered questions; kept while the page is open.
let fillMode = "recommend";

// Compare the values and labels the user reviewed, without serializing media.
export function reviewKey({ questions, open, answers }, comment) {
  const words = reviewWords();
  return JSON.stringify([
    comment, open.map(q => q.id), answers,
    questions.map(q => [q.id, q.title, q.type, q.mine, describe(q, answers[q.id], words)]),
  ]);
}

export function openReview({ plan, comment, onSend, onJump, askName = null }) {
  const proposed = plan("recommend");
  const skipped = plan("skip");
  const mine = proposed.open.filter(q => q.mine && !q.optional);
  const allRecommended = proposed.open.every(q => usesRecommendation(q, proposed.answers[q.id]));
  const count = h("p", { id: "rv-open" });
  let open, reviewed;
  const words = reviewWords();
  const list = h("div.rv-list");
  // The digest marks "left to the agent" with an emoji; on the page it is the same hand as the "Agent decides" chip.
  const handed = (text) => (text.startsWith("🤝 ") ? [h("i.rv-ic", { html: icon("hand") }), text.slice("🤝 ".length)] : [text]);
  const render = () => {
    const current = fillMode === "recommend" ? proposed : skipped;
    const { answers: final, questions: visible } = current;
    open = current.open;
    reviewed = reviewKey(current, comment);
    count.textContent = t("review.open", open.length);
    list.replaceChildren(
      ...visible.flatMap((q, i) => [
        h(
          "button.rv-row",
          { type: "button", class: open.includes(q) ? "auto" : "", onclick: () => (close(), onJump(q.id)) },
          h("span.rv-n", {}, String(i + 1)),
          h("span.rv-q", { html: mdInline(q.title) }),
          h("span.rv-a", {}, ...handed(describe(q, final[q.id], words)), extrasNote(final[q.id])),
        ),
        issueCards(answerIssues(q, final[q.id]), { compact: true }),
      ]).filter(Boolean),
    );
  };
  render();
  const choice = (mode) =>
    h(
      "label.rv-choice",
      {},
      h("input", { type: "radio", name: "rv-fill", value: mode, checked: fillMode === mode, onchange: () => ((fillMode = mode), render()) }),
      h("span", {}, t(mode === "recommend" && !allRecommended ? "review.fill.delegate" : `review.fill.${mode}`)),
    );
  const status = mine.length
    ? h("div.rv-warn.block", { html: icon("hand") }, h("div.rv-body", {}, h("p", {}, t("review.mine", mine.length)), h("ul.rv-mine", {}, mine.map((q) => h("li", { html: mdInline(q.title) })))))
    : open.length
    ? h(
        "div.rv-warn",
        { html: icon("alert") },
        h(
          "div.rv-body",
          {},
          count,
          h("div.rv-fill", { role: "radiogroup", "aria-labelledby": "rv-open" }, choice("recommend"), choice("skip")),
        ),
      )
    : h("p.rv-ok", { html: `${icon("check")}${t("review.ok")}` });
  const back = open.length
    ? h("button.btn.ghost", { type: "button", "data-autofocus": mine.length ? "" : null, onclick: () => (close(), onJump((mine[0] || open[0]).id)) }, t("review.fillIn"))
    : h("button.btn.ghost", { type: "button", onclick: () => close() }, t("common.back"));
  // An exported file asks who answered: the agent may get several answer files back.
  const name = askName && h("input.rv-name-input", { type: "text", maxlength: 80, value: askName.value || "", placeholder: t("review.namePh"), autocomplete: "name" });
  const send = h("button.btn.primary", {
    type: "button",
    disabled: mine.length > 0,
    "data-autofocus": mine.length || name ? null : "",
    html: `${askName ? t("review.download") : t("review.send")}${icon(askName ? "download" : "arrow")}`,
    onclick: () => (close(), onSend(fillMode, name?.value.trim() || "", reviewed)),
  });
  const close = openModal(
    h(
      "div.review",
      {},
      h("h2.modal-title", {}, t("review.title")),
      status,
      list,
      comment && h("p.rv-comment", {}, t("review.comment", comment)),
      name && h("label.rv-name", {}, h("span", {}, t("review.name")), name),
      h("div.modal-actions", {}, !askName && !mine.length && h("p.modal-hint", {}, t("review.hint")), back, send),
    ),
    { wide: true },
  );
  return { send: () => send.click() };
}

export const reviewWords = () => ({
  t,
  yesBut: (text) => t("sum.condition", text),
  none: (text) => t("quick.noneSet", text),
  later: (text) => t("sum.later", text),
  explain: t("rv.explain"),
  skip: t("rv.skip"),
  delegate: t("rv.delegate"),
  autoSkip: t("rv.autoSkip"),
  autoDelegate: t("rv.autoDelegate"),
  against: (recs) => t("rv.against", recs),
  own: (text) => t("rv.own", text),
});

function extrasNote(r) {
  const bits = [r?.note && t("review.note"), r?.attachments?.length && `📎 ${r.attachments.length}`].filter(Boolean);
  return bits.length ? h("span.rv-extra", {}, bits.join(" · ")) : null;
}

const KEYS = [
  ["1–9", "keys.pick"],
  ["J / K", "keys.move"],
  ["N", "keys.next"],
  ["⌘K", "keys.find"],
  ["R", "keys.rec"],
  ["E", "keys.explain"],
  ["D", "keys.delegate"],
  ["S", "keys.skip"],
  ["M", "keys.note"],
  ["Alt + ↑↓", "keys.rank"],
  ["⌘V", "keys.paste"],
  ["⌘⏎", "keys.submit"],
  ["Esc", "keys.esc"],
];

export function openHelp() {
  openModal(
    h(
      "div.help",
      {},
      h("h2.modal-title", {}, t("keys.title")),
      h("dl.keys", {}, KEYS.map(([k, d]) => [h("dt", {}, h("kbd", {}, shortcut(k))), h("dd", {}, t(d))])),
      h("div.modal-actions", {}, h("button.btn.primary", { type: "button", onclick: () => closeCurrent?.() }, t("keys.ok"))),
    ),
  );
}

export function confirmCancel(onConfirm) {
  const close = openModal(
    h(
      "div.confirm-cancel",
      {},
      h("h2.modal-title", {}, t("cancel.title")),
      h("p", {}, t("cancel.text")),
      h(
        "div.modal-actions",
        {},
        h("button.btn.ghost", { type: "button", "data-autofocus": "", onclick: () => close() }, t("common.back")),
        h("button.btn.danger", { type: "button", onclick: () => (close(), onConfirm()) }, t("cancel.confirm")),
      ),
    ),
  );
}

let toastTimer = null;
let toastRound = null;
export function toast(text, roundId = null) {
  const el = $("#toast");
  toastRound = roundId;
  el.textContent = text;
  el.classList.add("show");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove("show"), 2200);
}

export function dismissRoundToast(id) {
  if (toastRound === id) $("#toast").classList.remove("show");
}
