import { motionAllowed, play } from "../motion.js";

const settleEase = "cubic-bezier(.16, 1, .3, 1)";
const animations = new WeakMap();

export function pose(el) {
  const { transform, opacity } = getComputedStyle(el);
  return { transform, opacity };
}

function cancel(el) {
  const move = animations.get(el);
  animations.delete(el);
  move?.cancel();
}

export function animateFrom(el, from, { to, duration = 240, easing = settleEase, done } = {}) {
  cancel(el);
  const move = play(el, [from, to || pose(el)], { duration, easing });
  if (!move) return done?.();
  animations.set(el, move);
  const finish = () => {
    if (animations.get(el) !== move) return;
    animations.delete(el);
    done?.();
  };
  move.finished.then(finish, finish);
}

export function discard(el) {
  cancel(el);
  el.remove();
}

export function depart(card, from, side, onDone) {
  const exits = {
    left: "translateX(-118%) rotate(-14deg)",
    right: "translateX(118%) rotate(14deg)",
    skip: "translateY(-76%) scale(.94)",
    own: "translateY(-32px) scale(.96)",
  };
  const { offsetWidth, offsetHeight } = card;
  card.classList.replace("front", "departing");
  card.inert = true;
  card.setAttribute("aria-hidden", "true");
  card.classList.remove("dragging");
  card.dataset.pick = side;
  card.style.width = `${offsetWidth}px`;
  card.style.height = `${offsetHeight}px`;
  card.querySelectorAll("[id]").forEach((el) => el.removeAttribute("id"));
  animateFrom(card, from, {
    to: { transform: exits[side], opacity: 0 },
    duration: side === "own" ? 190 : 260,
    easing: "cubic-bezier(.28, .65, .35, 1)",
    done: () => {
      discard(card);
      queueMicrotask(onDone);
    },
  });
}

function settle(card, stack) {
  const elements = [card, ...stack.querySelectorAll(".sw-card.back")];
  const positions = elements.map(pose);
  card.classList.remove("dragging");
  delete card.dataset.pick;
  card.style.removeProperty("transform");
  card.style.removeProperty("opacity");
  card.style.removeProperty("--intent");
  stack.style.removeProperty("--lift");
  elements.forEach((el, i) => animateFrom(el, positions[i], { duration: 230 }));
}

const interactive = "button, a, textarea, input, video, audio, summary, select, [contenteditable], .media-stop, .sw-ask, .sw-explain, .sw-facets, .sw-edit-bar";

export function bindDrag(s, card) {
  let drag = null;

  function move(e) {
    const stack = card.parentElement;
    if (!drag || drag.id !== e.pointerId || !card.classList.contains("front")) return;
    const dx = e.clientX - drag.x;
    const dy = e.clientY - drag.y;
    if (!drag.axis) {
      if (Math.max(Math.abs(dx), Math.abs(dy)) < 8) return;
      if (Math.abs(dx) >= Math.abs(dy) * .85) drag.axis = "x";
      else if (e.pointerType !== "touch" && dy < 0) drag.axis = "y";
      else { drag = null; return; }
      const from = pose(card);
      const matrix = new DOMMatrixReadOnly(from.transform === "none" ? undefined : from.transform);
      drag.pose = { x: matrix.e, y: matrix.f, angle: Math.atan2(matrix.b, matrix.a) * 180 / Math.PI, scale: Math.hypot(matrix.a, matrix.b) };
      cancel(card);
      stack.querySelectorAll(".sw-card.back").forEach(cancel);
      card.style.opacity = from.opacity;
      card.classList.add("dragging");
      if (!card.hasPointerCapture(e.pointerId)) card.setPointerCapture(e.pointerId);
    }
    const x = drag.axis === "x" ? dx : dx * .18;
    const y = drag.axis === "y" ? Math.min(0, dy) : e.pointerType === "touch" ? 0 : dy * .18;
    const amount = (drag.axis === "x" ? Math.abs(x) : -y) / drag.threshold;
    const progress = Math.min(1, amount);
    const side = drag.axis === "y" ? "skip" : x < 0 ? "left" : "right";
    drag.pick = amount >= 1 ? side : null;
    card.dataset.pick = side;
    card.style.setProperty("--intent", progress);
    if (motionAllowed()) {
      const tilt = Math.max(-12, Math.min(12, x / 22));
      const { x: px, y: py, angle, scale } = drag.pose;
      card.style.transform = `translate(${px + x}px, ${py + y}px) rotate(${angle + tilt}deg) scale(${scale})`;
      stack.style.setProperty("--lift", progress * .66);
    }
  }

  function end(e, pick = false) {
    if (!drag || drag.id !== e.pointerId) return;
    const stack = card.parentElement;
    const side = drag.pick;
    const moved = drag.axis;
    drag = null;
    if (!moved || !card.classList.contains("front") || !stack) return;
    if (pick && side) s.answer(side);
    if (card.classList.contains("front") && card.parentElement === stack) settle(card, stack);
  }

  card.addEventListener("pointerdown", (e) => {
    if (!e.isPrimary || e.button !== 0 || s.finishing || s.savingEdit || e.target.closest(interactive)) return;
    drag = { id: e.pointerId, x: e.clientX, y: e.clientY, threshold: Math.min(110, Math.max(70, card.offsetWidth * .25)) };
  });
  card.addEventListener("pointermove", move);
  card.addEventListener("pointerup", (e) => {
    if (drag?.axis) move(e);
    end(e, true);
  });
  card.addEventListener("pointercancel", end);
  card.addEventListener("lostpointercapture", (e) => {
    if (e.target === card) end(e);
  });
  card.addEventListener("pointerleave", (e) => {
    if (!drag?.axis) end(e);
  });
}
