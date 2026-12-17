// choice.js — what single, multi and confirm share: the option cards, the
// click that picks one, and the digest line. Not a type itself.
// The page's strings and media renderer come in on ctx, so this loads under Node.

import { h, icon } from "../dom.js";
import { md, mdInline } from "../md.js";
import { play } from "../motion.js";
import { defaultSelected, joinParts, ownPart, selectedPart } from "./shared.js";

export const emptyChoice = (q) => ({ selected: defaultSelected(q) });

export const describeChoice = (q, r, w) => joinParts(selectedPart(q, r, w), ownPart(r, w));

export function renderChoice(q, ctx) {
  const { t } = ctx;
  const g = ctx.glossary;
  const multi = q.type === "multi";
  const box = h(`div.opts.${q.type === "confirm" ? "confirm" : q.layout}`, {
    role: multi ? "group" : "radiogroup",
    "aria-label": q.title,
  });
  q.options.forEach((o, i) => {
    const opt = h(
      "div.opt",
      {
        role: multi ? "checkbox" : "radio",
        tabindex: "0",
        "aria-checked": "false",
        class: [o.danger && "danger", o.recommended && "rec", q.type === "confirm" && `c-${o.id}`].filter(Boolean).join(" "),
        dataset: { oid: o.id },
        onclick: (e) => {
          if (e.target.closest("a, button, iframe, .media-stop")) return;
          const selection = window.getSelection();
          if (selection?.rangeCount && !selection.isCollapsed && opt.contains(selection.getRangeAt(0).commonAncestorContainer)) return;
          choose(q, o.id, ctx);
        },
        onkeydown: (e) => {
          if (e.target !== e.currentTarget) return;
          if (e.key === " " || e.key === "Enter") {
            e.preventDefault();
            choose(q, o.id, ctx);
          } else if (!e.altKey && !e.metaKey && !e.ctrlKey && ["ArrowDown", "ArrowRight", "ArrowUp", "ArrowLeft", "Home", "End"].includes(e.key)) {
            // arrow keys move inside the option group, as in a native radio group
            const all = [...box.querySelectorAll(":scope > .opt")];
            const at = all.indexOf(e.currentTarget);
            const to = e.key === "Home" ? 0 : e.key === "End" ? all.length - 1 : (at + (e.key === "ArrowDown" || e.key === "ArrowRight" ? 1 : -1) + all.length) % all.length;
            e.preventDefault();
            all[to]?.focus();
          }
        },
      },
      h("span.mark", { html: icon(multi ? "check" : "dot") }),
      h(
        "div.opt-body",
        {},
        h(
          "div.opt-top",
          {},
          h("span.opt-label", { html: mdInline(o.label, g) }),
          o.recommended && h("span.badge.rec", { html: `${icon("star")}${t("opt.rec")}` }),
          o.danger && h("span.badge.danger", { html: `${icon("alert")}${t("opt.danger")}` }),
          o.tags.map((tag) => h("span.badge.tag", {}, tag)),
        ),
        o.recommended && o.reason && h("div.opt-reason.rich", { html: mdInline(o.reason, g) }, evLabel(o.evidence?.reason, t)),
        o.detail && h("div.opt-detail.rich", { html: md(o.detail, g) }),
        o.then && h("div.opt-then.rich", { html: mdInline(o.then, g) }),
        prosCons(o, g, t),
        metrics(o, t),
        ctx.renderMedia(o, optCtx(q, o, ctx), q.id),
      ),
      i < 9 && h("kbd.opt-key", { "aria-hidden": "true" }, String(i + 1)),
    );
    box.append(opt);
  });
  return box;
}

export function choose(q, oid, ctx) {
  // A card can briefly show an older list while its text field has focus.
  if (ctx.available && !ctx.available(q).some(o => o.id === oid)) return;
  const a = ctx.answers[q.id];
  let selected;
  if (q.type === "multi") {
    const on = a.selected.includes(oid);
    if (!on && q.max && a.selected.length >= q.max) {
      ctx.toast(ctx.t("multi.max", q.max));
      ctx.shake(q.id);
      return;
    }
    selected = on ? a.selected.filter((x) => x !== oid) : [...a.selected, oid];
  } else {
    selected = a.selected[0] === oid ? [] : [oid];
  }
  const flag = a.flag === "explain" ? "explain" : null;
  ctx.set(q.id, { selected, flag, ...(q.type === "multi" ? {} : { other: "" }) });
  if (q.type === "confirm" && oid === "change" && selected.length) ctx.openNote(q.id);
}

// The number keys pick the n-th option.
export const keys = {
  pick(q, n, ctx) {
    const o = q.options[n - 1];
    if (o) choose(q, o.id, ctx);
  },
};

export function sync(card, q, a) {
  for (const el of card.querySelectorAll(".opt")) {
    const on = a.selected.includes(el.dataset.oid);
    const changed = el.classList.contains("sel") !== on;
    el.classList.toggle("sel", on);
    el.setAttribute("aria-checked", String(on));
    if (changed) {
      play(el.querySelector(".mark"), on
        ? [{ scale: 0.78 }, { scale: 1.12, offset: 0.6 }, { scale: 1 }]
        : [{ scale: 1 }, { scale: 0.92, offset: 0.5 }, { scale: 1 }],
      { duration: on ? 220 : 150 });
    }
  }
}

// A small label on a point that says how well it is known: measured, estimate or guess; the source is its tooltip.
export function evLabel(ev, t) {
  if (!ev?.kind) return null;
  return h(`span.ev.ev-${ev.kind}`, { title: ev.source ? t("ev.source", ev.source) : t(`ev.${ev.kind}.hint`) }, t(`ev.${ev.kind}`));
}

function prosCons(o, g, t) {
  if (!o.pros.length && !o.cons.length) return null;
  const col = (items, evs, cls, sign) =>
    items.length ? h(`ul.pc.${cls}`, {}, items.map((item, i) => h("li", {}, h("span.sign", {}, sign), h("span", { html: mdInline(item, g) }), evLabel(evs?.[i], t)))) : null;
  return h("div.proscons", {}, col(o.pros, o.evidence?.pros, "pro", "+"), col(o.cons, o.evidence?.cons, "con", "−"));
}

function metrics(o, t) {
  if (!o.metrics.length) return null;
  return h(
    "div.metrics",
    {},
    o.metrics.map(({ label, value }) =>
      h(
        "span.metric",
        { title: typeof value === "number" ? t("metric.of5", label, value) : `${label}: ${value}` },
        h("span.m-label", {}, label),
        typeof value === "number"
          ? h("span.dots", {}, [1, 2, 3, 4, 5].map((n) => h(`i${n <= value ? ".on" : ""}`)))
          : h("span.m-val", {}, String(value)),
        evLabel(o.evidence?.metrics?.[label], t),
      ),
    ),
  );
}

// A picture of an option opens in the lightbox with "pick this one" for that option.
function optCtx(q, o, ctx) {
  if (!ctx.lightbox) return ctx;
  const c = Object.create(ctx);
  c.lightbox = (images, i, qid, opts = {}) =>
    ctx.lightbox(images, i, qid, {
      ...opts,
      pick: { label: o.label, selected: () => ctx.answers[q.id].selected.includes(o.id), on: () => ctx.answers[q.id].selected.includes(o.id) || choose(q, o.id, ctx) },
    });
  return c;
}
