// A collection uses the existing round and conversation. Closing it returns
// the conversation to the agent without manufacturing a question or a vote.
import { $, h, icon } from "./dom.js";
import { t } from "./i18n.js";
import { md } from "./md.js";
import { issueCollection } from "./issues/index.js";
import { eyebrow } from "./header.js";
import { hideBar } from "./round.js";
import { roundActions } from "./actions.js";
import { modalOpen, openModal, toast } from "./overlays.js";
import { holdReload, submitRound } from "./net.js";

function help() {
  const keys = [["/", "search"], ["↑ ↓", "keys"], ["Esc", "back"]];
  const close = openModal(h("section.help", {},
    h("h2.modal-title", {}, t("keys.title")),
    h("dl.keys", {}, keys.map(([key, action]) => [h("dt", {}, h("kbd", {}, key)), h("dd", {}, t("browse." + action))])),
    h("button.btn", { type: "button", onclick: () => close() }, t("common.back"))));
}

export function mountBrowse({ id, spec }, env) {
  const finish = async () => {
    if (env.offline || close.disabled || modalOpen()) return;
    close.disabled = true;
    try {
      const { result } = await submitRound(id, { answers: {} });
      if (close.isConnected) env.finished(id, result);
    } catch (e) {
      if (e.status === 409 && close.isConnected) env.switchTo(id);
      else toast(t("toast.sendFailed"));
    } finally { close.disabled = false; }
  };
  const close = h("button.btn.sm.browse-close", { type: "button", onclick: finish }, t("browse.close"));
  const collection = issueCollection();
  const background = [spec.intro, spec.recap, spec.context].filter(Boolean).join("\n\n");
  const heading = h("div.browse-heading", {},
    h("h1", {}, spec.title),
    background && h("button.icon-btn", { type: "button", title: t("context"), "aria-label": t("context"), html: icon("note"),
      onclick: () => {
        const dismiss = openModal(h("div", {}, h("h2.modal-title", {}, t("context")),
          h("div.rich", { html: md(background, spec.glossary) }),
          h("button.btn", { type: "button", onclick: () => dismiss() }, t("common.back"))));
      } }),
    !env.offline && [roundActions(id, 0), close]);
  document.body.classList.add("browse-mode");
  hideBar();
  $("#main").replaceChildren(eyebrow({ ...env, help }), heading, collection);
  document.title = spec.title + " — decide";
  holdReload("view", () => close.disabled);
  return {
    id, mode: "browse", spec, help, setDialog() {},
    // Reading has no keyboard shortcut to submit a decision.
    finish() {},
    find: () => $(".issue-search input", collection)?.focus(),
    stop() {
      holdReload("view", () => false);
      document.body.classList.remove("browse-mode");
    },
  };
}
