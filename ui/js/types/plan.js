// plan — exact source ranges, shared by the browser, the answer importer and the server.
import { h, iconEl } from "../dom.js";
import { editText, planHeading } from "../record-text.js";
import { planReader } from "./plan-reader.js";
import { prediction } from "./plan-example.js";
import { approvalText, context, locationOf, review, suggestion } from "./plan-review.js";

const editKeys = new Set(["id", "start", "end", "quote", "replacement", "comment"]);
const string = v => typeof v === "string" && !/[\uD800-\uDFFF]/u.test(v);
const words = v => string(v) && Boolean(v.trim());
const record = v => v && typeof v === "object" && !Array.isArray(v);

export function validRange(text, e) {
  return Boolean(record(e) && Number.isInteger(e.start) && Number.isInteger(e.end)
    && e.start >= 0 && e.end > e.start && e.end <= text.length
    && string(e.quote) && text.slice(e.start, e.end) === e.quote);
}

function validEdits(text, edits) {
  if (!Array.isArray(edits) || edits.length > text.length) return false;
  const ids = new Set();
  for (const e of edits) {
    if (!validRange(text, e) || Object.keys(e).some(k => !editKeys.has(k)) || !words(e.id) || ids.has(e.id)) return false;
    ids.add(e.id);
    if ("comment" in e && !words(e.comment)) return false;
    if ("replacement" in e) {
      if (!string(e.replacement) || e.replacement === e.quote) return false;
    } else if (!("comment" in e)) return false;
  }
  return [...edits].sort((a, b) => a.start - b.start).every((e, i, all) => !i || all[i - 1].end <= e.start);
}

// Only a deliberate decision may reach wait. The page also stores its in-progress form in planDraft.
export function validPlanAnswer(q, a) {
  if (typeof q?.plan?.text !== "string" || !record(a) || a.auto || a.planDraft != null
      || a.flag != null || !validEdits(q.plan.text, a.edits)) return false;
  return a.planAction === (a.edits.length ? "revise" : "approve");
}

export const emptyAnswer = () => ({ planAction: null, edits: [], planDraft: null });
export const isAnswered = validPlanAnswer;
export const compact = (q, a) => validPlanAnswer(q, a) ? { planAction: a.planAction, edits: a.edits } : {};

export function check(q, raw, { warn }) {
  if (!("edits" in raw || "planAction" in raw || "planDraft" in raw)) return {};
  if (!validPlanAnswer(q, raw)) warn("invalid plan decision or edit range. The whole decision was dropped");
  return compact(q, raw);
}

export function describe(q, r, w) {
  if (!validPlanAnswer(q, r)) return "";
  const t = w?.t;
  if (r.planAction === "approve") return t ? approvalText(q.plan, t) : "approve plan as written";
  if (!t) {
    const edits = r.edits.map(e => `   ${e.replacement === "" ? "delete" : "edit"} ${JSON.stringify(e)}`);
    return ["revise plan (UTF-16 offsets, end exclusive)", ...edits].join("\n");
  }
  return [t("plan.revise"), ...r.edits.map(e => editText({
    ...e, heading: planHeading(q.plan.text, e.start) || locationOf(q.plan.text, e, t),
  }, t))].join(" · ");
}

export function sync(card, q, a) {
  card.querySelector(".plan")?._paint(q, a);
}

const button = (style, label, action, icon) => h(`button.${style}`,
  { type: "button", onclick: action }, icon && iconEl(icon), label);

// A textarea normalizes CRLF and CR to LF. Both native selection and search use its coordinates.
// Map the two boundaries back instead of searching for the selected words in the original.
function sourceOffsets(text) {
  const starts = [0];
  for (let i = 0; i < text.length; i++) {
    if (text[i] === "\r" && text[i + 1] === "\n") i++;
    starts.push(i + 1);
  }
  return starts;
}

// Some browsers scroll a read-only textarea on Shift + arrow. Extend the range by a
// grapheme instead, so a keyboard selection cannot stop in the middle of an emoji.
function navigateSource(source, e) {
  if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(e.key) || e.altKey || e.isComposing) return;
  const { selectionStart: start, selectionEnd: end, selectionDirection, value } = source;
  const [anchor, focus] = selectionDirection === "backward" ? [end, start] : [start, end];
  const left = e.key === "ArrowLeft";
  let next;
  if (e.key === "Home" || (left && e.metaKey)) next = e.ctrlKey ? 0 : value.slice(0, focus).lastIndexOf("\n") + 1;
  else if (e.key === "End" || (e.key === "ArrowRight" && e.metaKey)) {
    const newline = value.indexOf("\n", focus);
    next = e.ctrlKey || newline < 0 ? value.length : newline;
  } else if (e.ctrlKey) return;
  else if (!e.shiftKey && start !== end) next = left ? start : end;
  else {
    const parts = new Intl.Segmenter().segment(value);
    const part = parts.containing(left ? focus - 1 : focus);
    next = !part ? focus : left ? part.index : part.index + part.segment.length;
  }
  e.preventDefault();
  const from = e.shiftKey ? anchor : next;
  source.setSelectionRange(Math.min(from, next), Math.max(from, next), next < from ? "backward" : "forward");
}

function finder(source, pick, t, focusPlan) {
  const input = h("input", { type: "search", placeholder: t("plan.find"), "aria-label": t("plan.find"),
    oninput: find, onkeydown: e => {
      if (e.key === "Enter" && !e.isComposing) {
        e.preventDefault();
        move(e.shiftKey ? -1 : 1);
      }
      if (e.key === "Escape") {
        e.preventDefault();
        toggle.click();
      }
    },
  });
  const count = h("span.plan-count", { role: "status" });
  const arrow = (delta, icon, key) => h("button.icon-btn", {
    type: "button", "aria-label": t(key), title: t(key), onclick: () => move(delta),
  }, iconEl(icon));
  const prev = arrow(-1, "up", "plan.prev");
  const next = arrow(1, "down", "plan.next");
  const row = h("div.plan-find", { hidden: true }, input, count, prev, next);
  const toggle = button("chip.ghost", t("plan.find"), () => {
    row.hidden = !row.hidden;
    toggle.setAttribute("aria-expanded", String(!row.hidden));
    if (row.hidden) focusPlan();
    else {
      input.focus();
      input.select();
      find();
    }
  }, "search");
  toggle.setAttribute("aria-expanded", "false");
  let hits = [];
  let pos = 0;

  function find() {
    const s = source.value, term = input.value;
    hits = [];
    if (term) {
      for (let i = s.indexOf(term); i !== -1; i = s.indexOf(term, i + 1)) hits.push(i);
    }
    prev.disabled = next.disabled = hits.length < 2;
    pos = 0;
    move(0);
  }

  function move(delta) {
    if (!hits.length) {
      count.textContent = input.value ? t("plan.noMatch") : "";
      source.setSelectionRange(0, 0);
    } else {
      pos = (pos + delta + hits.length) % hits.length;
      count.textContent = `${pos + 1} / ${hits.length}`;
      source.setSelectionRange(hits[pos], hits[pos] + input.value.length);
    }
    pick();
  }

  return { row, toggle };
}

export function render(q, ctx) {
  const { t } = ctx;
  const { text, example } = q.plan;
  const offsets = sourceOffsets(text);
  const answer = () => ctx.answers[q.id];
  const root = h("div.plan");
  const editor = h("div.plan-editor");
  const source = h("textarea.plan-source", {
    readonly: true, rows: Math.min(12, text.split(/\r\n?|\n/).length), spellcheck: "false",
    "aria-label": t("plan.source"),
    onselect: () => { if (document.activeElement === source) pick(); },
    onkeydown: e => { navigateSource(source, e); pick(); },
    onpointerup: pick,
  });
  source.value = text;
  source.setSelectionRange(0, 0);
  const reader = planReader(source, pick, t, navigateSource);
  const focusPlan = () => (source.hidden ? reader.page : source).focus();
  const { row, toggle } = finder(source, pick, t, focusPlan);
  const hint = h("div.plan-hint.plan-instructions", {}, t("plan.selection"),
    h("span.plan-keys", { "aria-hidden": "true" }, h("kbd", {}, "Shift"), " + ", h("kbd", {}, "←"), " ", h("kbd", {}, "→")));
  const head = h("div.plan-head", {}, h("span.plan-heading", {}, t(q.plan.previous ? "plan.version" : "plan.source")),
    h("div.plan-tools", {}, reader?.button, toggle));
  const selected = h("div.plan-selection", { "aria-live": "polite" });
  const replace = h("textarea", { rows: 2, placeholder: t("plan.replaceHint"), oninput: saveEntry });
  const comment = h("textarea", { rows: 2, placeholder: t("plan.commentHint"), oninput: saveEntry });
  const remove = h("input", { type: "checkbox", onchange: saveEntry });
  const fields = h("div.plan-fields", {},
    h("label", {}, t("plan.replacement"), replace),
    h("label", {}, t("plan.comment"), comment),
    h("label.plan-remove", {}, remove, t("plan.delete")));
  const add = button("btn", t("plan.add"), stage, "plus");
  const cancel = button("btn.ghost", t("plan.cancel"), () => {
    clearSelection();
    saveDraft(edits);
    returnToSource();
  });
  const warning = h("div.plan-notice", { role: "alert", hidden: true });
  const composer = h("div.plan-composer", { hidden: true }, selected, fields, warning, h("div.plan-actions", {}, add, cancel));
  const list = h("ol.plan-edits");
  const title = h("div.plan-heading");
  const status = h("div.plan-hint", { role: "status" });
  const confirm = button("btn.primary", "", () => {
    if (!confirm.disabled) ctx.set(q.id, {
      planAction: edits.length ? "revise" : "approve", edits, planDraft: null, touched: true, flag: null,
    });
  });
  const reopen = button("btn", t("plan.reopen"), () => {
    saveDraft(edits);
    returnToSource();
  }, "pen");
  const footer = h("div.plan-actions.plan-footer", {}, status, confirm, reopen);
  confirm.classList.add("plan-confirm");
  add.classList.add("plan-stage");
  const reset = button("btn", t("plan.reset"), () => {
    clearSelection();
    saveDraft([]);
  });
  const invalid = h("div.plan-notice", { hidden: true }, t("plan.invalid"), reset);
  const content = h("div.plan-content", {}, reader?.page, source);
  editor.append(head, hint, row, content, composer);
  const model = example && prediction(text, example, t, range => {
    if (choice || locked) return;
    choose(range);
    focusStep(replace);
  });
  if (model) editor.append(model);
  editor.append(title, list, invalid, footer);
  const previous = review(q.plan, t, restore);
  if (previous) root.append(previous);
  root.append(editor);

  let edits = [];
  let choice = null;
  let locked = false;
  let listKey;

  function focusStep(control) {
    control.focus({ preventScroll: true });
    control.scrollIntoView({ block: "center" });
    return true;
  }
  root.focusPending = (single) => {
    if (locked || (answer().flag && !(answer().flag === "explain" && answer().planDraft))) return false;
    if (choice && (single || answer().planDraft?.entry))
      return focusStep(fields.hidden ? cancel : !add.disabled ? add : remove.checked ? comment : replace);
    const restore = !edits.length && previous?.querySelector(".plan-loss .plan-restore:enabled");
    if (restore && single) return focusStep(restore);
    if (edits.length || (single && !q.optional)) return focusStep(confirm);
    return false;
  };

  function restore(proposal) {
    if (locked) return;
    if (choice || answer().planDraft?.entry) {
      message(t("plan.finish"));
      return root.focusPending(true);
    }
    const edit = { id: crypto.randomUUID(), ...proposal };
    const next = [...edits, edit].sort((a,b) => a.start - b.start);
    if (!validEdits(text, next)) {
      const row = list.querySelector("button");
      if (row) focusStep(row);
      return;
    }
    saveDraft(next);
    focusStep(confirm);
  }

  function saveDraft(next, entry = null) {
    const planDraft = next.length || entry ? { edits: next, entry } : null;
    ctx.set(q.id, { ...emptyAnswer(), planDraft, touched: false, flag: null }, { quiet: Boolean(entry) });
  }

  function clearSelection() {
    choice = null;
    composer.hidden = true;
    source.setSelectionRange(source.selectionEnd, source.selectionEnd);
    replace.value = comment.value = "";
    remove.checked = false;
  }

  function returnToSource() {
    // Chromium can restore its last selection on focus, even if it was collapsed on blur.
    if (reader?.page.contains(document.getSelection()?.anchorNode)) document.getSelection().removeAllRanges();
    focusPlan();
    source.setSelectionRange(source.selectionEnd, source.selectionEnd);
  }

  function pick(partial = false) {
    if (locked) return;
    const start = offsets[source.selectionStart], end = offsets[source.selectionEnd];
    if (choice?.start === start && choice?.end === end) return;
    if (answer().planDraft?.entry) {
      // Changing the selection must never silently retarget a comment that is being typed.
      if (start !== end) message(t("plan.finish"));
      return;
    }
    if (start === end) {
      choice = null;
      composer.hidden = true;
      confirm.disabled = false;
      return;
    }
    choose({ start, end, quote: text.slice(start, end) }, partial === true);
  }

  function choose(anchor, partial = false) {
    choice = anchor;
    selected.replaceChildren(context(text, choice, t));
    // Keep the selected words and the form next to the search input on phones.
    if (!row.hidden && row.nextElementSibling !== composer) row.after(composer);
    if (row.hidden && content.nextElementSibling !== composer) content.after(composer);
    const overlap = edits.some(e => e.start < choice.end && e.end > choice.start);
    fields.hidden = add.hidden = overlap || partial;
    if (partial && !overlap) selected.append(h("div.plan-notice", {}, t("plan.partial"), " ",
      button("link-btn", t("plan.sourceToggle"), () => {
        reader.showSource();
        choose(anchor);
      })));
    if (overlap) selected.append(h("div.plan-notice", {}, t("plan.overlap")));
    composer.hidden = false;
    confirm.disabled = true;
    refresh();
  }

  function message(value) {
    warning.hidden = !value;
    warning.textContent = value || "";
  }

  function refresh() {
    replace.disabled = remove.checked;
    const unchanged = !remove.checked && replace.value === choice.quote;
    message(unchanged ? t("plan.unchangedEdit") : "");
    add.disabled = unchanged || (!remove.checked && !replace.value && !comment.value.trim());
  }

  function saveEntry() {
    if (!choice || locked) return;
    refresh();
    saveDraft(edits, { ...choice, replacement: replace.value, comment: comment.value, remove: remove.checked });
  }

  function stage() {
    if (locked || !choice || add.disabled || fields.hidden) return;
    const edit = { id: crypto.randomUUID(), ...choice };
    if (remove.checked || replace.value) edit.replacement = remove.checked ? "" : replace.value;
    if (comment.value.trim()) edit.comment = comment.value;
    const next = [...edits, edit].sort((a, b) => a.start - b.start);
    if (!validEdits(text, next)) return message(t("plan.invalid"));
    clearSelection();
    if (reader?.page.contains(document.getSelection()?.anchorNode)) document.getSelection().removeAllRanges();
    saveDraft(next);
    confirm.focus();
  }

  function paintList() {
    const key = JSON.stringify([edits, locked]);
    if (key === listKey) return;
    listKey = key;
    title.hidden = list.hidden = !edits.length;
    title.textContent = t("plan.suggestions", edits.length);
    list.replaceChildren(...edits.map((e, i) => {
      const undo = button("chip.ghost", t("plan.undo"), () => {
        saveDraft(edits.filter(other => other.id !== e.id), answer().planDraft?.entry);
        (list.children[Math.min(i, edits.length - 1)]?.querySelector("button") || confirm).focus();
      }, "undo");
      undo.setAttribute("aria-label", t("plan.undoAt", i + 1));
      return h("li", {}, suggestion(text, e, t), !locked && undo);
    }));
  }

  root._paint = (current, a) => {
    const draft = a.planDraft;
    const entry = draft?.entry;
    const confirmed = validPlanAnswer(current, { ...a, flag: null });
    const stale = current.plan?.text !== text;
    const bad = stale || (!confirmed && (a.planAction != null || a.edits?.length > 0
      || (draft != null && !validEdits(text, draft.edits)) || (entry && !validRange(text, entry))));
    invalid.hidden = !bad;
    reset.hidden = stale;
    footer.hidden = Boolean(bad);
    locked = Boolean(confirmed || bad);
    edits = bad ? [] : confirmed ? a.edits : draft?.edits || [];
    hint.hidden = toggle.hidden = locked;
    if (locked) row.hidden = true;
    if (entry && !locked) {
      if (replace.value !== entry.replacement) replace.value = entry.replacement;
      if (comment.value !== entry.comment) comment.value = entry.comment;
      remove.checked = entry.remove;
      if (choice?.start !== entry.start || choice?.end !== entry.end) {
        choose({ start: entry.start, end: entry.end, quote: entry.quote });
      } else refresh();
    } else if (choice && (locked || remove.checked || replace.value || comment.value)) clearSelection();
    model?.preview(edits, entry, locked);
    paintList();
    for (const control of previous?.querySelectorAll(".plan-restore") || []) {
      const p = control.proposal;
      const conflict = edits.find(e => p.start < e.end && p.end > e.start);
      const staged = conflict?.replacement === p.replacement && conflict?.start === p.start;
      control.disabled = locked || Boolean(conflict);
      control.querySelector(".plan-restore-text").textContent = t(staged ? "plan.staged" : conflict ? "plan.collision" : "plan.restore");
    }
    reopen.hidden = !confirmed;
    confirm.hidden = confirmed;
    confirm.disabled = Boolean(choice);
    confirm.classList.toggle("primary", edits.length > 0 || !previous?.approvalLabel);
    confirm.textContent = edits.length ? t("plan.confirm") : previous?.approvalLabel || t("plan.approve");
    root.dataset.step = confirmed ? "confirmed" : entry ? "editing" : edits.length ? "staged" : "ready";
    footer.classList.toggle("confirmed", confirmed);
    status.textContent = confirmed && !edits.length && previous?.approvalText
      ? previous.approvalText : t(confirmed ? (edits.length ? "plan.confirmed" : "plan.approved") : "plan.delivery");
  };
  root._paint(q, answer());
  return root;
}
