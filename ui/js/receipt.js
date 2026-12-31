import { h } from "./dom.js";
import { t } from "./i18n.js";

// Receiving the brief is a protocol acknowledgement. A later result is the
// agent's own description. Keep the two separate even after a page reload.
export function receipt(delivery) {
  const stages = ["saved", "received", "reported"];
  const steps = stages.map(name => h("li", {}, t("receipt." + name)));
  const el = h("div.receipt", { role: "status" }, h("ol.receipt-steps", { "aria-label": t("receipt.title") }, steps));
  let result;
  let previous;

  el.update = ({ delivered, receivedAt, report } = {}) => {
    const stage = report ? "reported" : delivered || receivedAt ? "received" : "saved";
    if (el.dataset.stage !== stage) {
      el.dataset.stage = stage;
      steps.forEach((step, i) => {
        step.classList.toggle("reached", i <= stages.indexOf(stage));
        if (stages[i] === stage) step.setAttribute("aria-current", "step");
        else step.removeAttribute("aria-current");
      });
    }
    if (["text", "version", "check"].every(key => previous?.[key] === report?.[key])) return;
    previous = report;
    result?.remove();
    result = report && h("div.receipt-result", {},
      h("strong", {}, report.text),
      report.version && h("span", {}, t("receipt.version"), " · ", h("code", {}, report.version)),
      report.check && h("span", {}, t("receipt.check"), " · ", report.check));
    if (result) el.append(result);
  };
  el.update(delivery);
  return el;
}
