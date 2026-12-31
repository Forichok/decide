// An interactive example is a forecast. Changing the sample alone never
// stages an edit. A linked limit goes through the normal editor.
import { h, iconEl } from "../dom.js";
import { limitRange, proposedLimit } from "./plan-changes.js";

export function prediction(text, example, t, edit) {
  const range = limitRange(text, example);
  // Changing the unit or the meaning of the rule invalidates the example
  // just as much as replacing the number with a non-numeric phrase.
  const scope = range && {
    start: Math.min(text.indexOf(example.anchor), Math.max(text.lastIndexOf("\n", range.start), text.lastIndexOf("\r", range.start)) + 1),
    end: Math.max(text.indexOf(example.anchor) + example.anchor.length,
      range.end + text.slice(range.end).split(/\r\n?|\n/, 1)[0].length),
  };
  const unit = n => t("plan.unit", n, example.unit);
  const result = h("output", { "aria-live": "polite" });
  const units = h("span");
  let limit = example.limit;
  const input = h("input", { type: "number", step: 1, value: limit, "aria-label": example.label, oninput: update });
  const hint = h("div.plan-hint");
  const pencil = range && h("button.link-btn.plan-edit-limit", {
    type: "button", onclick: () => edit(range),
  }, iconEl("pen"), t("plan.editLimit"));
  const tryNext = h("button.link-btn.plan-try", { type: "button", onclick: () => {
    input.value = String(otherValue());
    update();
  } });
  const panel = h("div.plan-example", {},
    h("div.plan-example-title", {}, h("b", {}, t("plan.forecast")), pencil),
    hint,
    h("div.plan-example-row", {}, h("label", {}, example.label, input, units), result),
    tryNext);

  function otherValue() {
    return input.valueAsNumber === limit + 1 ? limit : limit + 1;
  }
  function update() {
    const n = input.valueAsNumber;
    units.textContent = unit(n);
    result.classList.toggle("over", Number.isSafeInteger(n) && n > limit);
    result.textContent = !Number.isSafeInteger(n) ? t("plan.integer") : n <= limit ? example.allowed : example.above;
    const other = otherValue();
    tryNext.hidden = !Number.isSafeInteger(other);
    tryNext.textContent = t("plan.tryNumber", other, unit(other));
  }

  panel.preview = (edits, entry, locked) => {
    const pending = entry && (entry.remove || entry.replacement)
      ? [...edits, { ...entry, replacement: entry.remove ? "" : entry.replacement }] : edits;
    const wording = pending.some(e => e.replacement != null && (!scope ||
      (e.end > scope.start && e.start < scope.end && (e.end <= range.start || e.start >= range.end))));
    const next = wording ? null : range ? proposedLimit(range, pending) : example.limit;
    limit = next ?? example.limit;
    if (pencil) pencil.hidden = locked || wording || Boolean(entry) || edits.some(e => e.end > range.start && e.start < range.end);
    const message = next == null ? t("plan.originalExample")
      : (next === example.limit ? "" : t("plan.draftLimit") + " · " + example.limit + " → " + next + ". ")
        + t("plan.limit", limit, unit(limit));
    if (hint.textContent !== message) {
      hint.textContent = message;
      update();
    }
  };
  return panel;
}
