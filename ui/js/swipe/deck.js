// deck.js — the deck in the middle: the stack of cards (the front one, the next two peeking out
// behind it), the key strip under it and the "enough" button. When no card is left the stack shows
// the end card (end.js) and the strip goes away: the end card carries its own controls.

import { h, icon, $ } from "../dom.js";
import { t } from "../i18n.js";
import { play } from "../motion.js";
import { FACETS } from "../question.js";
import { backCard, frontCard } from "./card.js";
import { endCard } from "./end.js";
import { animateFrom, depart, discard, pose } from "./motion.js";

const PRELOAD = 2; // cards behind the front one whose media loads ahead

// A key of the strip: its keyboard key, its label, and a picture for touch screens, where the key means nothing.
function keyBtn(cls, key, label, onclick, pic) {
  return h(`button.sw-key.${cls}`, { type: "button", onclick, title: label, "aria-label": label }, h("kbd", {}, key), pic && h("i.sw-key-ic", { html: icon(pic) }), h("span", {}, label));
}

export function createDeck(s) {
  const stack = h("div.sw-stack");
  const keys = h(
    "div.sw-keys",
    {},
    keyBtn("left", "←", t("sw.keyLeft"), () => s.answer("left")),
    keyBtn("up", "↑", t("sw.keySkip"), () => s.answer("skip"), "skip"),
    keyBtn("down", "↓", t("sw.keyExplain"), () => s.openAsk(), "help"),
    keyBtn("fold", "␣", t("sw.keyFacets"), () => s.toggleFacets(), "chevron"),
    keyBtn("own", "↵", t("sw.keyOwn"), () => s.openOwn(), "pen"),
    keyBtn("undo", "⌫", t("sw.keyUndo"), () => s.undo(), "undo"),
    keyBtn("right", "→", t("sw.keyRight"), () => s.answer("right")),
  );
  const foot = h("div.sw-foot");
  const stopBtn = h("button.btn.ghost.sw-stop", { type: "button", "aria-haspopup": "dialog", onclick: (event) => s.finish(event), html: `${t("sw.enough")}<kbd>Esc</kbd>` });
  const doneBanner = h("div.sw-banner", { hidden: true });
  let frontSig = null; // the front card is rebuilt only when what it shows changes
  let endSig = null; // the same for the end-of-deck card
  let promoting = null;

  // The key strip stays on one line: while it wraps, it drops labels a step at a time.
  function fitKeys() {
    const shown = [...keys.children].filter((k) => !k.hidden && k.offsetParent);
    const wraps = () => new Set(shown.map((k) => k.offsetTop)).size > 1;
    keys.classList.remove("tight-1", "tight-2");
    if (wraps()) keys.classList.add("tight-1");
    if (wraps()) keys.classList.add("tight-2");
  }
  const keysFit = new ResizeObserver(() => fitKeys());
  keysFit.observe(stack);

  function paint({ exit, enter, newReplies } = {}) {
    const { deck } = s;
    const q = s.queue();
    const top = q[0];
    doneBanner.hidden = !(deck.done && top);
    if (!doneBanner.hidden && !doneBanner.firstChild) {
      doneBanner.append(h("span", {}, t("sw.doneEarly")), h("button.btn.primary.sm", { type: "button", "aria-haspopup": "dialog", onclick: s.finish }, t("sw.finish")));
    }
    const old = $(".sw-card.front", stack);
    const oldEnd = $(".sw-end", stack);
    const active = document.activeElement;
    const hadFocus = old?.contains(active) || oldEnd?.contains(active);
    const sameCard = Boolean(old && old.dataset.card === top?.id);
    const changing = !sameCard;
    const oldBacks = new Map([...stack.querySelectorAll(".sw-card.back")].map((el) => [el.dataset.card, el]));
    const positions = changing ? new Map([...oldBacks].map(([id, el]) => [id, pose(el)])) : new Map();
    const oldPose = old && pose(old);
    if (changing) {
      stack.style.removeProperty("--lift");
      promoting = null;
      if (old && exit) {
        const transition = { card: top?.id };
        promoting = transition;
        depart(old, oldPose, exit, () => {
          if (promoting === transition) promoting = null;
        });
      }
    }
    const returning = top && [...stack.querySelectorAll(".sw-card.departing")].find((el) => el.dataset.card === top.id);
    const returnPose = returning && pose(returning);
    if (returning) discard(returning);

    keys.hidden = !top;
    $(".sw-key.fold", keys).hidden = !(top && FACETS.some(([k]) => top[k]));
    fitKeys();
    if (top && !foot.contains(stopBtn)) foot.append(stopBtn);
    else if (!top) stopBtn.remove();
    if (!top) {
      frontSig = null;
      const sig = JSON.stringify([deck.done, s.server.digging || s.digging, s.server.thinking, s.listening]);
      if (sig === endSig && oldEnd) return;
      endSig = sig;
      if (old && !exit) discard(old);
      for (const el of oldBacks.values()) discard(el);
      oldEnd?.remove();
      const end = endCard(s);
      stack.prepend(end);
      if (old || enter) animateFrom(end, { transform: "translateY(8px) scale(.99)", opacity: .35 }, { duration: 200 });
      if (hadFocus || keys.contains(active)) ($("[data-autofocus]", end) || $("button", end))?.focus({ preventScroll: true });
      return;
    }
    endSig = null;
    oldEnd?.remove();
    s.readFor(top.id);
    q.slice(1, 3).forEach((c, i) => {
      const depth = i + 1;
      const existing = oldBacks.get(c.id);
      const shell = existing || backCard(c, depth);
      oldBacks.delete(c.id);
      if (!existing) {
        stack.prepend(shell);
        if (s.arrived.has(c.id)) animateFrom(shell, { transform: "translateY(38px) scale(.88)", opacity: 0 }, { duration: 280 });
      }
      const oldDepth = shell.classList.contains("b1") ? 1 : 2;
      if (oldDepth !== depth) {
        shell.classList.replace(`b${oldDepth}`, `b${depth}`);
        if (positions.has(c.id)) animateFrom(shell, positions.get(c.id));
      }
    });
    for (const el of oldBacks.values()) discard(el);
    const recheck = s.isRecheck(top.id);
    const editing = s.editing?.id === top.id;
    const answers = s.answers();
    const sig = JSON.stringify([top, s.dialog.filter((d) => d.qid === top.id), s.asking === top.id, s.writing === top.id, s.askSending.has(top.id), deck.glossary, recheck, (editing || recheck) && answers[top.id], top.from && answers[top.from]]);
    const front = !old || !sameCard || sig !== frontSig ? frontCard(s, top) : old;
    frontSig = sig;
    if (recheck && !front.classList.contains("recheck")) {
      front.classList.add("recheck");
      front.dataset.pre = s.answers()[top.id]?.side || "";
      const q = $(".sw-q", front);
      if (q) q.dataset.recheck = t("sw.recheck");
      // Why it came back, and one click to keep the earlier pick (the same arrow keeps it too).
      const why = s.states().stale.get(top.id);
      const old = s.answers()[top.id];
      $(".sw-question-head", front)?.after(
        h(
          "div.sw-recheck",
          { role: "status" },
          why && h("span.state-reason", {}, why),
          old && h("button.chip.ghost.state-act", { type: "button", dataset: { act: "keep" }, onclick: () => s.answer(old.side, old.text) }, t("state.keep")),
        ),
      );
    }
    const left = $(".sw-left-n", front);
    left.textContent = t("sw.leftN", q.length);
    if (s.arrived.size) {
      left.classList.remove("bump");
      void left.offsetWidth;
      left.classList.add("bump");
      s.arrived = new Set(); // slide in once, not on every repaint
    }
    if (front !== old) {
      const body = $(".sw-card-body", front);
      const scroll = sameCard ? $(".sw-card-body", old).scrollTop : 0;
      const focusSelectors = [".sw-ask-input", ".sw-ask-send", ".sw-explain-btn", ".sw-edit-cancel"];
      const selector = sameCard && hadFocus && focusSelectors.find((sel) => active.matches(sel));
      const control = selector && $(selector, front);
      // A quick reply can beat the HTTP acknowledgement. Keep the same
      // animation clock when closing the composer rebuilds this card.
      const moving = new Map();
      if (sameCard) for (const el of old.querySelectorAll("[data-reply]")) {
        const move = el.getAnimations().find(a => a.id === "sw-reply");
        if (move) moving.set(el.dataset.reply, move);
      }
      if (old && (!changing || !exit)) discard(old);
      stack.append(front);
      for (const el of front.querySelectorAll("[data-reply]")) {
        const move = moving.get(el.dataset.reply);
        if (move) move.effect.target = el;
        else if (newReplies?.has(el.dataset.reply)) {
          play(el, { opacity: [.25, 1], translate: ["0 5px", "0 0"] }, { id: "sw-reply", duration: 215 });
        }
      }
      body.scrollTop = scroll;
      if (hadFocus) (control || front).focus({ preventScroll: true });
      if (control instanceof HTMLTextAreaElement) control.setSelectionRange(active.selectionStart, active.selectionEnd, active.selectionDirection);
      if (changing && (old || oldEnd || enter)) {
        const lift = enter === "undo" ? { transform: "translateY(-18px) scale(.97)", opacity: .5 }
          : enter === "edit" || oldEnd ? { transform: "translateY(8px) scale(.985)", opacity: .45 }
          : positions.get(top.id) || { transform: "translateY(12px) scale(.96)", opacity: .82 };
        animateFrom(front, returnPose || lift);
      } else if (sameCard && (oldPose.transform !== "none" || Number(oldPose.opacity) < 1)) {
        stack.style.removeProperty("--lift");
        animateFrom(front, oldPose);
      }
    }
    preload(q.slice(1, 1 + PRELOAD));
  }

  // The next cards' pictures and clips load while the user reads the front one.
  const loaded = new Set();
  const keep = []; // video elements stay referenced, or the browser drops the download
  function preload(cards) {
    for (const node of cards.flatMap((c) => [c, c.left, c.right])) {
      const imgs = [...(node.images || []).map((i) => i.src), ...(node.compare && !node.compare.live ? [node.compare.before.src, node.compare.after.src] : []), ...(node.video || []).filter((v) => v.gif).map((v) => v.src)];
      for (const src of imgs.filter((x) => x && !loaded.has(x))) {
        loaded.add(src);
        Object.assign(new Image(), { decoding: "async", referrerPolicy: "no-referrer" }).src = src;
      }
      for (const v of (node.video || []).filter((x) => !x.gif && !loaded.has(x.src))) {
        loaded.add(v.src);
        const el = Object.assign(document.createElement("video"), { preload: "auto", muted: true, referrerPolicy: "no-referrer", src: v.src });
        keep.push(el);
        if (keep.length > 6) keep.shift().removeAttribute("src");
      }
      if (node.preview && !loaded.has(node.preview.src)) {
        loaded.add(node.preview.src);
        document.head.append(h("link", { rel: "prefetch", referrerpolicy: "no-referrer", href: node.preview.src }));
      }
    }
  }

  function focus(selector) {
    const front = $(".sw-card.front", stack);
    if (!front) return;
    if (selector === ".sw-card.front") {
      front.focus({ preventScroll: true });
      return;
    }
    const control = $(selector, front);
    if (!control) return;
    control.focus();
    if (selector !== ".sw-own-input") return;
    const box = control.closest(".sw-own-box");
    const body = $(".sw-card-body", front);
    const reveal = () => {
      const target = box.offsetHeight <= body.clientHeight ? box : control;
      target.scrollIntoView({ block: "nearest", inline: "nearest", behavior: "instant" });
    };
    reveal();
    // This opening rebuilds the card. Its pictures can move the composer as they load.
    for (const image of body.querySelectorAll("img")) {
      if (!image.complete) image.addEventListener("load", () => {
        if (document.activeElement === control) reveal();
      }, { once: true });
    }
  }
  function shown() {
    const front = $(".sw-card.front", stack);
    if (!front) return;
    const id = front.dataset.card;
    // A push can still become next while the previous card is leaving.
    if (promoting?.card !== id || front.classList.contains("dragging") || s.asking === id || s.writing === id) return id;
  }
  return { stack, keys, foot, doneBanner, paint, focus, shown, stop: () => keysFit.disconnect() };
}
