import { h } from "../dom.js";
import { t } from "../i18n.js";
import { openModal } from "../overlays.js";

const word = (key, ...args) => t("va.retry." + key, ...args);
const button = (key, onclick) => h("button.link-btn", { type: "button", onclick }, word(key));

function request(mark, save) {
  const prior = mark.recheck?.sample;
  const count = h("input", { type: "number", min: 1, max: 10000, step: 1, required: true,
    value: prior?.count ?? 81, "aria-label": word("count") });
  const units = h("select", { "aria-label": word("sample"), onchange: () => {
    count.hidden = count.disabled = units.value === "empty";
  } }, ["words", "characters", "empty"].map(unit =>
    h("option", { value: unit, selected: prior?.unit === unit }, word(unit, count.valueAsNumber))));
  count.addEventListener("input", () => {
    for (const option of units.options) option.textContent = word(option.value, count.valueAsNumber);
  });
  count.hidden = count.disabled = units.value === "empty";
  const send = h("button.btn.primary", { type: "submit" }, word("send"));
  const form = h("form.va-sample", { onsubmit: async e => {
    e.preventDefault();
    if (send.disabled) return;
    const sample = { unit: units.value, ...(count.disabled ? {} : { count: count.valueAsNumber }) };
    send.disabled = true;
    if (await save({ op: "recheck", ref: mark.id, sample })) close();
    else send.disabled = false;
  } }, h("h2.modal-title", {}, word("title")), h("p", {}, mark.text),
    h("p.va-meta", {}, word("privacy")),
    h("div.va-sample-fields", {}, count, units),
    h("div.modal-actions", {}, h("button.btn.ghost", { type: "button", onclick: () => close() }, t("va.cancel")), send));
  const close = openModal(form);
}

export function checkReport(result) {
  return result && h("div.va-check-report", {},
    h("strong", {}, word(result.verdict)),
    h("span.va-meta", {}, result.check, " · ", h("code", { title: result.build }, result.build.slice(0, 8))),
    result.detail && h("span", {}, result.detail));
}

export function markInfo(mark, save) {
  const { element, viewport, recheck: check } = mark;
  if (!element && !save && !check) return null;
  const box = element && [element.x, element.y, element.w, element.h].map(v => Math.round(v * 100) + "%");
  const sample = check?.sample;
  const signature = sample && (sample.unit === "empty" ? word("empty") : sample.count + " " + word(sample.unit, sample.count));
  const passed = check?.result?.verdict === "pass";
  const verify = async e => {
    const control = e.currentTarget;
    control.disabled = true;
    if (!await save({ op: "verify", ref: mark.id, askId: check.askId, value: !check.confirmed })) control.disabled = false;
  };
  return h("div.va-remark-check", {},
    element && h("div.va-meta", {}, [word("role", element.role), element.name, viewport].join(" · "),
      h("span.va-check-box", { title: word("bounds") }, " · ", box[0], ", ", box[1], " · ", box[2], " × ", box[3])),
    check && h("div.va-check-result", { "aria-live": "polite" },
      h("span", {}, word("synthetic"), " · ", signature),
      check.result ? checkReport(check.result) : h("span.va-meta", {}, word("pending")),
      check.confirmed && h("strong", {}, word("confirmed")),
      passed && save && button(check.confirmed ? "undo" : "confirm", verify)),
    save && (!check || (check.result && !check.confirmed)) && button(check ? "repeat" : "request", () => request(mark, save)));
}
