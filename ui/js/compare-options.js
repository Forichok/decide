// Compare any two choices by consequence, evidence and cost without scrolling
// between their cards. Picking here uses the same answer path as the main list.
import { h, icon } from "./dom.js";
import { t } from "./i18n.js";
import { md, mdInline } from "./md.js";
import { openModal } from "./overlays.js";
import { play } from "./motion.js";
import { choose, evLabel } from "./types/choice.js";

export function compareButton(q, ctx) {
  if (!["single", "multi"].includes(q.type) || q.options.length < 2) return null;
  if (!q.options.some(o => o.detail || o.then || o.reason || o.images?.length || o.metrics?.length || o.pros?.length || o.cons?.length)) return null;
  return h("button.option-compare", {
    type: "button", "aria-haspopup": "dialog", onclick: () => compare(ctx.question(q.id), ctx),
    html: `${icon("comparison")}${t("pair.compare")}`,
  });
}

function compare(q, ctx) {
  if (!q || !["single", "multi"].includes(q.type)) return;
  const options = ctx.available(q);
  if (options.length < 2) return;
  const picked = o => ctx.answers[q.id].selected.includes(o.id);
  const preferred = options.filter(picked);
  const pair = [...new Set([...preferred, ...options.filter(o => o.recommended), ...options])].slice(0, 2);
  const heads = h("div.pair-grid.pair-heads");
  const rows = h("div.pair-rows", { tabindex: "0" });
  const actions = h("div.pair-grid.pair-actions");
  const panel = h("section.pair", {},
    h("div.pair-title", {}, h("h2.modal-title", { html: mdInline(q.title) }),
      h("button.icon-btn", { type: "button", "aria-label": t("lb.close"), html: icon("x"), onclick: () => close() })),
    heads, rows, actions);
  const close = openModal(panel, { wide: true, onClose: () => { ctx.syncPair = null; } });
  // An agent patch or another tab can change the available choices while the dialog is open.
  ctx.syncPair = () => {
    const next = ctx.available(q);
    if (next.length !== options.length || next.some((o, i) => o !== options[i])) {
      close();
      return;
    }
    for (const [i, button] of [...actions.children].entries()) {
      const on = picked(pair[i]);
      button.setAttribute("aria-pressed", String(on));
      button.textContent = t(on ? "pair.picked" : "pair.pick");
    }
  };

  function heading(o, i) {
    const label = t(i === 0 ? "pair.left" : "pair.right");
    const selector = options.length > 2 && h("select", {
      "aria-label": label,
      onchange: e => {
        const next = options.find(option => option.id === e.target.value);
        if (next === pair[1 - i]) pair[1 - i] = pair[i];
        pair[i] = next;
        paint();
        play(rows, { opacity: [.48, 1] }, { duration: 180 });
        heads.querySelectorAll("select")[i].focus();
      },
    }, options.map(option => h("option", { value: option.id, selected: o === option }, option.label)));
    return h("div.pair-heading", {},
      h("strong", { html: mdInline(o.label) }),
      selector && h("span", { html: icon("chevron") }), selector,
      o.recommended && h("span.badge.rec", { html: `${icon("star")}${t("opt.rec")}` }),
      o.danger && h("span.badge.danger", { html: `${icon("alert")}${t("opt.danger")}` }));
  }

  function paint() {
    heads.replaceChildren(...pair.map(heading));
    rows.replaceChildren();
    rows.scrollTop = 0;
    const row = (label, render) => {
      const cells = pair.map(render);
      if (cells.every(v => !v)) return;
      rows.append(h("section.pair-row", {}, label && h("h3", {}, label),
        h("div.pair-grid", {}, cells.map(value => h("div.rich", {}, value || "—")))));
    };
    row("", o => o.images?.length && h("div.pair-shots", {}, o.images.map(img =>
      h("img", { src: img.src, alt: img.caption || o.label, loading: "lazy" }))));
    row(t("pair.then"), o => o.then && h("span", { html: mdInline(o.then, ctx.glossary) }));
    const labels = new Set(pair.flatMap(o => o.metrics.map(m => m.label)));
    for (const label of labels) row(label, o => {
      const metric = o.metrics.find(m => m.label === label);
      if (!metric) return null;
      const n = metric.value;
      return h("strong", {}, typeof n === "number" ? `${n} / 5` : String(n), evLabel(o.evidence?.metrics?.[label], t));
    });
    for (const key of ["pros", "cons"]) row(t("pair." + key), o =>
      o[key].length && h("ul", { class: key }, o[key].map((point, i) =>
        h("li", { html: mdInline(point, ctx.glossary) }, evLabel(o.evidence?.[key]?.[i], t)))));
    row(t("pair.reason"), o => o.recommended && o.reason &&
      h("span", { html: mdInline(o.reason, ctx.glossary) }, evLabel(o.evidence?.reason, t)));
    row(t("pair.details"), o => o.detail && h("div", { html: md(o.detail, ctx.glossary) }));
    actions.replaceChildren(...pair.map(o => h("button.btn", {
      type: "button", "aria-label": t("pair.toggle", o.label), onclick: () => {
        choose(q, o.id, ctx);
        if (q.type === "single" && picked(o) && panel.isConnected) close();
      },
    })));
    ctx.syncPair();
  }
  paint();
}
