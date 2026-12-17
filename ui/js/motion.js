// Short, interruptible effects. The DOM always holds the final state.
const preference = globalThis.matchMedia?.("(prefers-reduced-motion: reduce)");
const running = new Map();

export const motionAllowed = () => !preference?.matches;
preference?.addEventListener?.("change", () => {
  if (!motionAllowed()) for (const effect of running.values()) effect.cancel();
});

export function play(el, frames, options = {}) {
  if (!el?.animate || !el.isConnected || !motionAllowed()) return null;
  running.get(el)?.cancel();
  const effect = el.animate(frames, {
    duration: 230, easing: "cubic-bezier(.2,.8,.2,1)", ...options,
  });
  running.set(el, effect);
  const clear = () => { if (running.get(el) === effect) running.delete(el); };
  effect.finished.then(clear, clear);
  return effect;
}

// A disclosure changes the size of its container. Read the current animated
// height first so a second click reverses the movement without snapping.
export function resizePanel(el, change) {
  if (!el?.isConnected || !motionAllowed() || !el.animate) return change();
  const from = el.getBoundingClientRect().height;
  running.get(el)?.cancel();
  change();
  const to = el.getBoundingClientRect().height;
  if (to && Math.abs(from - to) > 1) {
    play(el, { height: [from + "px", to + "px"], overflow: ["clip", "clip"] },
      { duration: to > from ? 230 : 165 });
  }
}

// The scrim and its content share a lifetime. Release focus and hit testing
// immediately. A rapid reopen takes ownership before the old finish callback.
export function showLayer(root) {
  const opacity = root.inert ? getComputedStyle(root).opacity : 0;
  root.inert = false;
  root.hidden = false;
  play(root, { opacity: [opacity, 1] }, { duration: 165 });
}

export function dismissLayer(root) {
  const box = root.querySelector(".modal");
  if (box && motionAllowed()) {
    play(box, { transform: [getComputedStyle(box).transform, "translateY(4px) scale(.99)"] }, { duration: 125 });
  }
  root.inert = true;
  const done = () => {
    if (!root.inert || running.has(root)) return;
    root.hidden = true;
    root.inert = false;
    root.replaceChildren();
  };
  const exit = play(root, { opacity: [getComputedStyle(root).opacity, 0] },
    { duration: 125, easing: "ease-out" });
  if (exit) exit.finished.then(done, done);
  else {
    running.get(root)?.cancel();
    running.delete(root);
    done();
  }
}

// Slide only the selected surface. Text and hit targets keep their positions.
export function slideSelection(group, change) {
  if (!group.isConnected || !motionAllowed()) return change();
  const selected = () => group.querySelector('button[aria-pressed="true"]');
  const current = selected();
  const indicator = group.querySelector(".selection-slide");
  const from = (indicator || current)?.getBoundingClientRect();
  change();
  const next = selected();
  if (next === current) return;
  indicator?.remove();
  if (!next || !from?.width) return;
  const to = next.getBoundingClientRect();
  // Wrapped groups switch rows directly instead of crossing unrelated labels.
  if (!to.width || Math.abs(to.top - from.top) > 2) return;
  const surface = document.createElement("span");
  surface.className = "selection-slide";
  surface.setAttribute("aria-hidden", "true");
  next.append(surface);
  const effect = play(surface, {
    transform: [`translateX(${from.left - to.left}px) scaleX(${from.width / to.width})`, "none"],
  }, { duration: 245, easing: "cubic-bezier(.16,.85,.25,1)" });
  const clean = () => surface.remove();
  if (effect) effect.finished.then(clean, clean);
  else clean();
}
