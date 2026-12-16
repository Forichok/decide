// quick.js — the ready answers of a choice question: "Yes, but…" (the picked option plus a condition),
// "None, suggest others" (flag "none" and an optional note) and "Later" (flag "later" and a revisit text).
// renderQuick(q, ctx) gives the buttons for the actions row and one panel for the text each of them asks.
// Save the full answer through ctx.set, just like picking an option.

import { h, icon, $ } from "./dom.js";
import { t } from "./i18n.js";
import { isReadyFlag } from "./logic.js";
import { choiceKey } from "./types/shared.js";

const MODES = ["yes", "none", "later"];
const CHOICE = new Set(["single", "multi", "confirm"]);

export const hasQuick = (q) => CHOICE.has(q.type);

// What each button asks for. `needs` is what the text must hold before it saves.
const SPEC = {
  yes: { icon: "check", label: "quick.yes", title: "quick.yesTitle", hint: "quick.yesHint", field: "condition", needsText: true },
  none: { icon: "swap", label: "quick.none", title: "quick.noneTitle", hint: "quick.noneHint", field: "note", needsText: false },
  later: { icon: "clock", label: "quick.later", title: "quick.laterTitle", hint: "quick.laterHint", field: "revisit", needsText: true },
};

const picked = (a) => a.selected.length > 0 || a.other.trim().length > 0;

// A draft is private to this tab until Save. Keep an earlier choice's condition
// here too, so comparing another option and coming back restores the original.
export function quickEdits(roundId) {
  const key = "decide.quick." + roundId;
  const unpack = rows => new Map((rows || []).map(([id, entries]) => [id, new Map(entries)]));
  const pack = map => [...map].map(([id, entries]) => [id, [...entries]]);
  let drafts = new Map(), conditions = new Map();
  try {
    const saved = JSON.parse(sessionStorage.getItem(key) || "{}");
    drafts = unpack(saved.drafts);
    conditions = unpack(saved.conditions);
  } catch {}
  function persist() {
    try {
      if (!drafts.size && !conditions.size) sessionStorage.removeItem(key);
      else sessionStorage.setItem(key, JSON.stringify({ drafts: pack(drafts), conditions: pack(conditions) }));
    } catch {}
  }
  return {
    // Later and None apply to the question. Each selection has its own Yes, but… field.
    get(id, bound) {
      const fields = drafts.get(id);
      return fields?.get("") || fields?.get(bound);
    },
    set(id, mode, bound, text) {
      const fields = drafts.get(id) || new Map();
      const slot = mode === "yes" ? bound : "";
      if (text !== null) fields.set(slot, { mode, text });
      else if (!fields.delete(slot)) return;
      if (fields.size) drafts.set(id, fields);
      else drafts.delete(id);
      persist();
    },
    switchPick(id, previous, next) {
      const from = choiceKey(previous), to = choiceKey(next);
      if (from === to) return previous.condition;
      const saved = conditions.get(id) || new Map();
      if (previous.condition) saved.set(from, previous.condition);
      else saved.delete(from);
      const restored = saved.get(to);
      saved.delete(to);
      if (saved.size) conditions.set(id, saved);
      else conditions.delete(id);
      if (previous.condition || restored) persist();
      return restored || "";
    },
    forget(id) {
      conditions.delete(id);
      drafts.delete(id);
      persist();
    },
    clear() {
      drafts.clear();
      conditions.clear();
      persist();
    },
  };
}

export function renderQuick(q, ctx) {
  const edits = ctx.ui.quick;
  let bound = choiceKey(ctx.answers[q.id]);
  const panel = h("div.quick-panel", { hidden: true, dataset: { qid: q.id } });
  const state = h("button.quick-state.editable", { type: "button", hidden: true, onclick: () => {
    const { flag } = ctx.answers[q.id];
    show(isReadyFlag(flag) ? flag : "yes");
  } });
  const input = h("input.quick-input", { type: "text", "aria-label": "" });
  const hint = h("span.quick-hint");
  const save = h("button.btn.quick-save", { type: "button", onclick: () => submit() }, t("quick.save"));
  const undo = h("button.chip.ghost.quick-undo", { type: "button", onclick: () => clear() }, t("quick.undo"));
  const close = h("button.icon-btn.sm", { type: "button", "aria-label": t("quick.cancel"), html: icon("x"), onclick: () => show(null) });
  panel.append(hint, h("div.quick-row", {}, input, save, undo, close));
  input.addEventListener("input", () => {
    const mode = panel.dataset.mode;
    const dirty = input.value !== initial(mode);
    panel.toggleAttribute("data-dirty", dirty);
    edits.set(q.id, mode, bound, dirty ? input.value : null);
  });
  input.addEventListener("keydown", (e) => {
    if (e.isComposing) return;
    if (e.key === "Enter") {
      e.preventDefault();
      e.stopPropagation();
      submit();
    } else if (e.key === "Escape") {
      e.stopPropagation();
      show(null);
    }
  });

  const buttons = h("div.quick", { role: "group", "aria-label": t("quick.group") }, h("span.action-cap", { "aria-hidden": "true" }, t("quick.group")));
  for (const mode of MODES) {
    buttons.append(
      h("button.chip.ghost.quick-btn", {
        type: "button",
        dataset: { quick: mode },
        "aria-pressed": "false",
        title: t(SPEC[mode].title),
        html: `${icon(SPEC[mode].icon)}${t(SPEC[mode].label)}`,
        onclick: () => (panel.dataset.mode === mode ? show(null) : show(mode)),
      }),
    );
  }

  function initial(mode) {
    const a = ctx.answers[q.id];
    return mode === "none" && a.flag !== "none" ? "" : a[SPEC[mode].field] || "";
  }

  function show(mode, draft) {
    if (mode && !draft && panel.hasAttribute("data-dirty") && !panel.hidden) {
      if (mode !== panel.dataset.mode) ctx.toast(t("quick.unfinished"));
      input.focus();
      return;
    }
    const a = ctx.answers[q.id];
    if (mode === "yes" && !picked(a)) {
      ctx.toast(t("quick.pickFirst"));
      ctx.shake(q.id);
      return;
    }
    if (!mode) edits.set(q.id, panel.dataset.mode, bound, null);
    panel.toggleAttribute("data-dirty", Boolean(draft));
    if (!mode) delete panel.dataset.mode;
    else panel.dataset.mode = mode;
    if (mode) {
      const s = SPEC[mode];
      input.value = draft?.text ?? initial(mode);
      input.setAttribute("aria-label", t(s.hint));
      input.placeholder = t(s.hint);
      hint.textContent = "";
      if (!draft) requestAnimationFrame(() => input.focus());
    }
    paint();
  }

  function submit() {
    const mode = panel.dataset.mode;
    if (!mode) return;
    const text = input.value.trim();
    if (SPEC[mode].needsText && !text && !(mode === "yes" && ctx.answers[q.id].condition)) {
      input.focus();
      return;
    }
    if (mode === "yes" && !picked(ctx.answers[q.id])) return ctx.toast(t("quick.pickFirst"));
    if (mode === "yes") ctx.set(q.id, { condition: text, flag: ctx.answers[q.id].flag === "explain" ? "explain" : null });
    if (mode === "none") ctx.set(q.id, { flag: "none", selected: [], other: "", condition: "", revisit: "", note: text });
    if (mode === "later") ctx.set(q.id, { flag: "later", selected: [], other: "", condition: "", revisit: text });
    show(null);
  }

  // Takes the ready answer back: the question is open again.
  function clear() {
    const a = ctx.answers[q.id];
    if (a.flag === "none") ctx.set(q.id, { flag: null });
    else if (a.flag === "later") ctx.set(q.id, { flag: null, revisit: "" });
    else ctx.set(q.id, { condition: "" });
    show(null);
  }

  function paint() {
    const a = ctx.answers[q.id];
    const now = choiceKey(a);
    if (bound !== now) {
      bound = now;
      if (panel.dataset.mode === "yes") delete panel.dataset.mode;
      const draft = edits.get(q.id, bound);
      if (draft?.mode === "yes") return show("yes", draft);
    }
    const mode = panel.dataset.mode || "";
    panel.hidden = !mode;
    for (const b of buttons.querySelectorAll(".quick-btn")) {
      const m = b.dataset.quick;
      const on = m === "yes" ? Boolean(a.condition) && !isReadyFlag(a.flag) : a.flag === (m === "none" ? "none" : "later");
      b.classList.toggle("on", on);
      b.classList.toggle("open", m === mode);
      b.setAttribute("aria-pressed", String(on));
    }
    const has = mode === "yes" ? Boolean(a.condition) : a.flag === (mode === "none" ? "none" : "later");
    undo.hidden = !has;
    const text = summaryOf(a);
    state.hidden = !text;
    state.replaceChildren(text, h("span", { html: icon("pen") }));
  }

  panel._paint = paint;
  const draft = edits.get(q.id, bound);
  if (MODES.includes(draft?.mode)) show(draft.mode, draft);
  return { buttons, panel, state };
}

// The summary line under the options once a ready answer stands: what the agent will read.
export function summaryOf(a) {
  if (a.flag === "none") return t("quick.noneSet", a.note?.trim());
  if (a.flag === "later") return t("quick.laterSet", a.revisit?.trim());
  if (a.condition?.trim() && (a.selected.length || a.other?.trim())) return t("quick.yesSet", a.condition?.trim());
  return "";
}

export function syncQuick(card) {
  $(".quick-panel", card)?._paint?.();
}
