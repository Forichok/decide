// The same list works on a phone and from the keyboard. Its rows are a view of
// the current answers, including drafts and agent replies, never a second copy.
import { h, icon } from "./dom.js";
import { t } from "./i18n.js";
import { describe, finalizeAnswers, isResolved, visibleQuestions } from "./logic.js";
import { openModal, reviewWords } from "./overlays.js";

export function questionFinder({ spec, ctx, states, go }) {
  let update;
  function open() {
    if (update) return;
    let mode = "all";
    const input = h("input.jump-query", {
      type: "search", placeholder: t("jump.search"), "aria-label": t("jump.search"),
      "data-autofocus": true, autocomplete: "off", oninput: () => paint(),
    });
    const filters = h("div.jump-filters", { role: "group", "aria-label": t("jump.filter") });
    const results = h("div.jump-results");
    const count = h("span.jump-count", { role: "status" });
    const panel = h("section.jump", {},
      h("div.jump-head", {}, h("h2.modal-title", {}, t("toc.label")), count,
        h("button.icon-btn", { type: "button", "aria-label": t("lb.close"), html: icon("x"), onclick: () => close() })),
      input, filters, results);
    const close = openModal(panel, { wide: true, onClose: () => { update = null; } });
    const modes = ["all", "open", "important", "chat"];
    for (const key of modes) {
      filters.append(h("button.chip", { type: "button", dataset: { filter: key }, onclick: () => {
        mode = key;
        paint();
      } }));
    }
    function paint() {
      const st = states();
      const final = finalizeAnswers(spec, ctx.answers, { forced: st.forced });
      const query = input.value.trim().toLowerCase();
      const activeId = document.activeElement?.dataset.jump;
      const rows = visibleQuestions(spec, ctx.answers, st.forced).filter(q => !st.ghosts.has(q.id)).map((q, i) => {
        const a = ctx.answers[q.id];
        const messages = ctx.dialog.filter(d => d.qid === q.id);
        const important = q.stakes === "high" || q.reversible === false || q.mine;
        const open = !isResolved(q, a) || st.stale.has(q.id);
        const answer = describe(q, final[q.id], reviewWords());
        const chat = messages.flatMap(d => [d.ask, d.reply?.text]).filter(Boolean);
        const title = q.title.replace(/[*`]/g, "");
        const choices = (q.options || []).map(o => o.label);
        const fields = [title, answer, a.note, a.noteBeforeNone, ...choices, ...chat].filter(Boolean).map(String);
        const match = fields.find(v => v.toLowerCase().includes(query));
        const latest = messages.at(-1);
        const status = st.stale.has(q.id) ? t("state.check") : latest && !latest.reply ? t("jump.wait") :
          latest?.reply ? t("dlg.reply") : important ? t("jump.important") : "";
        const detail = query && match !== title ? match :
          mode === "chat" ? chat.at(-1) : answer !== "—" ? answer : a.note || t(q.optional ? "badge.optional" : "progress.state.open");
        return { id: q.id, i, title, detail, status, match, all: true, open, important, chat: messages.length > 0 };
      });
      for (const button of filters.children) {
        const key = button.dataset.filter;
        const n = rows.filter(row => row[key]).length;
        button.hidden = !n && key !== mode && key !== "open";
        button.setAttribute("aria-pressed", String(key === mode));
        button.textContent = t("jump." + key) + " · " + n;
      }
      const hits = rows.filter(row => row[mode] && row.match);
      count.textContent = hits.length + " / " + rows.length;
      results.replaceChildren(...hits.map(row =>
        h("button.jump-item", { type: "button", dataset: { jump: row.id }, onclick: () => { close(); go(row.id); } },
          h("span.jump-n", {}, String(row.i + 1)),
          h("span.jump-label", {}, h("strong", {}, row.title), h("span", {}, row.detail)),
          row.status && h("span.jump-status", {}, row.status))));
      if (!hits.length) results.append(h("p.jump-empty", {}, t("jump.empty")));
      if (activeId) ([...results.children].find(el => el.dataset.jump === activeId) || input).focus({ preventScroll: true });
    }
    panel.addEventListener("keydown", e => {
      if (e.isComposing || e.ctrlKey || e.metaKey || e.altKey) return;
      const items = [...results.querySelectorAll("button")];
      if (!items.length) return;
      if (e.target === input && e.key === "Enter") {
        e.preventDefault();
        items[0].click();
      }
      if (!["ArrowDown", "ArrowUp"].includes(e.key)) return;
      e.preventDefault();
      const at = items.indexOf(e.target);
      const next = e.key === "ArrowDown" ? items[at + 1] : at < 0 ? items.at(-1) : items[at - 1];
      (next || input).focus();
    });
    update = paint;
    paint();
  }
  return { open, sync: () => update?.() };
}
