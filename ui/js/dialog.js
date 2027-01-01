// dialog.js — live questions inside a card: what the user asked, the agent's
// answer with visuals (or a typing indicator), and the ask composer.

import { resizePanel } from "./motion.js";
import { h, icon, $ } from "./dom.js";
import { t } from "./i18n.js";
import { md } from "./md.js";
import { renderMedia } from "./media.js";
import { autosize } from "./inputs.js";
import { changesOf } from "./logic.js";

export function renderThread(q, ctx) {
  if (!ctx.live) return h("p.ask-later", { hidden: true, role: "status" }, t("dlg.later"));
  return h("div.thread", { id: `thread-${q.id}`, hidden: true }, h("div.ask-log", { "aria-live": "polite" }));
}

export function syncThread(card, q, ctx) {
  const box = $(".thread", card);
  if (!box) {
    $(".ask-later", card).hidden = ctx.answers[q.id].flag !== "explain";
    return;
  }
  const items = ctx.dialog.filter((d) => d.qid === q.id);
  const composing = ctx.ui.ask.has(q.id);

  // An incoming message must not replace the textarea or move the caret.
  const log = $(".ask-log", box);
  const key = JSON.stringify(items.map((d) => [d.id, d.seen, d.repliedAt || 0, Boolean(d.reply)]));
  if (log.dataset.key !== key) {
    // Keep a visible caret below new messages, but leave readers who scrolled away in place.
    const input = $(".ask-input:focus", box);
    const rect = input?.getBoundingClientRect();
    const following = rect && rect.bottom > 0 && rect.top < innerHeight;
    const previous = log.dataset.key && new Map(JSON.parse(log.dataset.key).map(([id, , , replied]) => [id, replied]));
    const messages = items.flatMap((d) => {
      const [mine, agent] = entry(d, q, ctx);
      if (previous && !previous.has(d.id) && mine) mine.classList.add("fresh-msg");
      if (previous && previous.get(d.id) !== Boolean(d.reply)) agent.classList.add("fresh-msg");
      return [mine, agent];
    });
    log.dataset.key = key;
    log.replaceChildren(...messages.filter(Boolean));
    if (following) input.scrollIntoView({ block: "nearest", behavior: "instant" });
  }
  const form = $(".ask-box", box);
  if (composing && !form) {
    resizePanel(box, () => {
      box.hidden = false;
      box.append(composer(q, ctx));
    });
  } else {
    box.hidden = !items.length && !composing;
    if (!composing) form?.remove();
  }
}

function entry(d, q, ctx) {
  const mine = (d.ask || !d.reply) && h("div.msg.me", {}, h("div.msg-who", {}, t("dlg.you")), h("div.msg-text", {}, d.ask || t("dlg.defaultAsk")));
  if (!d.reply) {
    return [
      mine,
      h(
        "div.msg.agent.typing",
        {},
        h("span.typing-dots", {}, h("i"), h("i"), h("i")),
        h("span", {}, d.seen ? t("dlg.writing") : t("dlg.queued")),
      ),
    ];
  }
  return [
    mine,
    h(
      "div.msg.agent",
      {},
      h("div.msg-who", { html: `${icon("spark")}${t("dlg.reply")}` }),
      d.reply.text && h("div.msg-text.rich", { html: md(d.reply.text, ctx.glossary) }),
      renderMedia(d.reply, ctx, q.id),
      changesList(d.reply),
    ),
  ];
}

// Under a reply: what it changed, one line per question or card (the op and its title).
function changesList(reply) {
  const list = changesOf(reply);
  if (!list.length) return null;
  return h("div.msg-changes", {}, h("div.msg-changes-head", {}, t("dlg.changed")), h("ul", {}, ...list.map((c) => h("li", { class: `op-${c.op}` }, `${t(`dlg.op.${c.op}`)}: ${c.title}`))));
}

function composer(q, ctx) {
  const send = async (text = ta.value.trim()) => {
    ta.focus({ preventScroll: true });
    if (!await ctx.sendAsk(q.id, text)) return;
    ta.value = "";
    autosize(ta);
    sync();
  };
  const ta = h("textarea.note.ask-input", {
    rows: "2", maxlength: 4000, placeholder: t("dlg.placeholder"), "aria-label": t("dlg.label"),
    oninput: () => {
      autosize(ta);
      ctx.ui.askDraft.set(q.id, ta.value);
      sync();
    },
    onkeydown: (e) => {
      if (e.isComposing) return;
      if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
        e.preventDefault();
        e.stopPropagation();
        send();
      } else if (e.key === "Escape") ctx.closeAsk(q.id);
    },
  });
  ta.value = ctx.ui.askDraft.get(q.id) || "";
  const submit = h("button.btn.primary.sm", { type: "button", onclick: () => send() });
  const prompts = h("div.ask-prompts", {},
    ["example", q.options.length >= 2 ? "difference" : "outcome"].map((kind) =>
      h("button.chip", { type: "button", title: t(`dlg.${kind}Ask`), onclick: () => send(t(`dlg.${kind}Ask`)) }, t(`dlg.${kind}`))),
  );
  function sync() {
    const own = Boolean(ta.value.trim());
    prompts.hidden = own;
    submit.replaceChildren(t(own ? "dlg.ask" : "dlg.simple"), h("span", { html: icon("arrow") }));
  }
  sync();
  requestAnimationFrame(() => autosize(ta));
  return h("div.ask-box", {}, ta, h("div.ask-row", {},
    prompts, h("span.spacer"),
    h("button.btn.ghost.sm", { type: "button", onclick: () => ctx.closeAsk(q.id) }, t("common.cancel")), submit,
  ), h("p.ask-hint", {}, t("dlg.hint")));
}

// The round conversation uses the same markdown and media as per-item explanations, without a qid.
export function roundMessage(m, ctx, pick, pickedOption) {
  const agent = m.from === "agent";
  const choice = m.choice && h("div.round-thread-choice", {},
    h("p", { html: md(m.choice.text) }),
    h("div.round-thread-options", {}, m.choice.options.map(option => h("button.btn.sm", {
      type: "button", "aria-pressed": String(m.picked === option), disabled: m.picked !== undefined || ctx.closed,
      onclick: () => pick(m.id, option),
    }, m.picked === option ? `${t("thread.picked")} ${option}` : option))),
  );
  return h(`article.msg.${agent ? "agent" : "me"}`, { dataset: { message: m.id, from: m.from } },
    h("div.msg-who", {}, agent ? t("dlg.reply") : t("thread.you"), h("time", { datetime: m.at }, new Date(m.at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }))),
    agent ? h("div.msg-text.rich", { html: md(m.text) }) : h("div.msg-text", {}, pickedOption === undefined ? m.text : t("thread.pickMessage", pickedOption)),
    m.media && renderMedia(m.media, ctx, ""),
    m.media && changesList(m.media),
    choice,
    !agent && h("p.round-thread-status", { role: "status", dataset: { status: m.status } }, t(`thread.${m.status}`)),
  );
}
