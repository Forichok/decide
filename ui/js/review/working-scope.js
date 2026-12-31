import { h } from "../dom.js";
import { t } from "../i18n.js";
import { includeInReview } from "../net.js";

export function workingScope(s, reload) {
  const { head, workingTree: scope } = s.rv.snapshot;
  const message = h("p.tf-warn", { role: "alert", hidden: true });
  const selected = new Set();
  const inputs = [];
  const submit = h("button.btn.primary", { type: "button", disabled: true, onclick: async () => {
    message.hidden = true;
    const warn = text => { message.textContent = text; message.hidden = false; };
    if (s.draft?.text || s.sending) return warn(t("scope.draft"));
    submit.disabled = true;
    inputs.forEach(box => { box.disabled = true; });
    try {
      s.persist();
      await includeInReview(s.id, head, [...selected]);
      reload();
    } catch (e) {
      submit.disabled = false;
      inputs.forEach(box => { box.disabled = false; });
      warn(e.status === 403 ? t("scope.denied") : e.status === 409 ? t("scope.changed") : e.message);
    }
  } }, t("scope.include"));
  const file = path => {
    const checkbox = h("input", { type: "checkbox", onchange: () => {
      if (checkbox.checked) selected.add(path);
      else selected.delete(path);
      submit.disabled = selected.size === 0;
    } });
    inputs.push(checkbox);
    return h("label", {}, checkbox, h("code", {}, path));
  };
  return h("section.cr-scope", {},
    h("h3.cr-sub", {}, t("scope.files"), " · ", scope.files.length),
    h("p", {}, t("scope.whole")),
    h("ul.cr-selected", {}, scope.files.map(path => h("li", {},
      h("code", {}, path), scope.mixed.includes(path) && h("span.tf-warn", {}, t("scope.mixed"))))),
    scope.expandedFrom && h("p.tf-warn", {}, t("scope.expanded")),
    s.rv.newer ? h("p.tf-warn", {}, t("scope.changed")) : scope.other.length > 0 && h("details", {},
      h("summary", {}, t("scope.more"), " · ", scope.other.length),
      h("div.cr-candidates", {}, scope.other.map(file)), message, submit));
}
