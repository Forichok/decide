import { issueCards } from "../issues/index.js";
import { h, icon } from "../dom.js";
import { t } from "../i18n.js";
import { mdInline } from "../md.js";
import { openModal } from "../overlays.js";
import { answerText } from "./card.js";

export function openHistory(s) {
  const cards = s.byId();
  const ghosts = s.states().ghosts;
  const entries = Object.entries(s.answers())
    .filter(([id]) => cards.has(id) && !ghosts.has(id))
    .sort(([, a], [, b]) => b.at - a.at);
  const close = openModal(h("div.sw-history", {},
    h("div.sw-history-head", {},
      h("h2.modal-title", {}, t("sw.historyTitle")),
      h("button.icon-btn", { type: "button", "aria-label": t("lb.close"), title: t("lb.close"), onclick: () => close(), html: icon("x") }),
    ),
    entries.length ? h("ul.sw-history-list", { role: "list" }, entries.map(([id, answer]) => {
      const card = cards.get(id);
      const title = h("span", { html: mdInline(card.title) }).textContent;
      return h("li", {}, h("button.sw-history-row", {
        type: "button",
        onclick: () => { close(); s.edit(id); },
      },
        h("span.sw-history-detail", {},
          h("span.sw-history-card", {}, title),
          h("span.sw-history-answer", {}, answerText(card, answer)),
        ),
        h("span.sw-history-edit", {}, t("sw.historyEdit"), h("span", { html: icon("right") })),
      ), issueCards(answer, { compact: true }));
    })) : h("p.sw-history-empty", {}, t("sw.historyEmpty")),
  ));
}
