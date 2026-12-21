import { h, $$ } from "../dom.js";
export { answerIssues } from "./model.js";
import { cardContent, glyph, stop, word } from "./parts.js";
import { createReader } from "./reader.js";
import { createCollection } from "./collection.js";

let round, modal, collection;

// The catalogue is local to one round, including its conversations and summary.
// An upsert supplies the full new catalogue and keeps existing button focus.
export function installIssues({ id, spec, ask, offline } = {}) {
  modal?.close();
  collection?.destroy();
  collection = null;
  round = { id, ask: !offline && ask, catalogue: new Map((spec?.issues || []).map(issue => [issue.id, issue])) };
}

export function updateIssues(issues) {
  round.catalogue.clear();
  for (const issue of issues) round.catalogue.set(issue.id, issue);
  for (const card of $$(".issue-card[data-issue]")) {
    const issue = round.catalogue.get(card.dataset.issue);
    if (!issue) continue;
    card.replaceChildren(...cardContent(issue, round.catalogue, card.dataset));
    if (card.dataset.focus) card.title = issue.title || issue.key || card.dataset.issue;
    card.hidden = false;
  }
  for (const el of $$(".issue-shortcuts")) refreshShortcuts(el);
  modal?.reader.update();
  collection?.update();
}

function open(id, trigger, section) {
  modal?.close();
  const instances = () => $$("button[data-issue]").filter(button => button.dataset.issue === id && button.dataset.jump === trigger.dataset.jump);
  const position = instances().indexOf(trigger);
  const dialog = h("dialog.issue-dialog.media-stop", {
    "aria-label": word("issue"), onkeydown: stop,
    oncancel: e => { e.preventDefault(); reader.back(); },
    onclose: () => { if (modal?.reader === reader) close(); },
    onclick: e => { if (e.target === dialog) close(); },
  });
  function close() {
    dialog.close();
    dialog.remove();
    modal = null;
    const opener = trigger.isConnected ? trigger : instances()[position];
    opener?.focus({ preventScroll: true });
  }
  const reader = createReader(round, { close });
  modal = { reader, close };
  dialog.append(reader.el);
  document.body.append(dialog);
  reader.show(id);
  dialog.showModal();
  reader.focus(section);
}

// A task in Swipe can open its discussion or code changes directly. All three
// buttons reuse the reader and the current round catalogue, even after an upsert.
export function issueShortcuts(id) {
  const el = h("div.issue-shortcuts.media-stop", { dataset: { issue: id } });
  refreshShortcuts(el);
  return el;
}

function refreshShortcuts(el) {
  const id = el.dataset.issue;
  const issue = round.catalogue.get(id);
  el.hidden = !issue;
  if (!issue) return;
  if (!el.children.length) {
    for (const [jump, symbol] of [["open", "book"], ["comments", "chat"], ["changes", "branch"]]) {
      const label = word(jump);
      el.append(h("button", {
        type: "button", title: label, "aria-label": label, "aria-haspopup": "dialog", dataset: { issue: id, jump },
        onclick: e => open(id, e.currentTarget, jump),
      }, glyph(symbol), h("span", {}, label), jump === "open" ? glyph("right") : h("b")));
    }
  }
  for (const button of el.children) {
    const key = button.dataset.jump;
    if (key === "open") continue;
    const count = issue[key]?.length ?? 0;
    button.hidden = !count;
    button.querySelector("b").textContent = count;
    button.setAttribute("aria-label", word(key) + " · " + count);
  }
}

export function issueCards(node, { compact = false, criteria = false, focus = false } = {}) {
  if (!round || !node?.issueRefs?.length) return null;
  // A thread can reconnect before its catalogue. Reserve each button so the
  // next update fills it in without replacing the message or the user's draft.
  const refs = [node.issueRefs].flat();
  const attrs = { onclick: stop, onpointerdown: stop, ondragstart: stop, ontouchstart: stop,
    onkeydown(e) {
      // Only activation belongs to the button. The round's other shortcuts
      // work again as soon as the reader returns focus to the card.
      if (e.key === "Enter" || e.key === " ") stop(e);
    },
  };
  return h("div.issue-cards.media-stop", attrs, refs.map(id => h("button.issue-card", {
    type: "button", hidden: !round.catalogue.has(id), class: compact ? "issue-compact" : "", "aria-haspopup": "dialog",
    title: focus && (round.catalogue.get(id)?.title || round.catalogue.get(id)?.key || id),
    dataset: { issue: id, ...(compact && { compact }), ...(criteria && { criteria }), ...(focus && { focus }) }, onclick: e => open(id, e.currentTarget),
  }, round.catalogue.has(id) && cardContent(round.catalogue.get(id), round.catalogue, { compact, criteria, focus }))));
}

export function issueCollection() {
  collection?.destroy();
  collection = createCollection(round);
  return collection.el;
}
