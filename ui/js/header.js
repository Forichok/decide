// header.js — round header (title, meta, intro, recap, context), tabs for
// parallel rounds, the project's decision journal, and the done / idle screens.

import { issueCards } from "./issues/index.js";
import { roundThreadButton } from "./round-thread.js";
import { roundActions } from "./actions.js";
import { recordText } from "./record-text.js";
import { h, icon } from "./dom.js";
import { lang, t } from "./i18n.js";
import { md, mdInline } from "./md.js";
import { getJournal } from "./net.js";
import { progressOf } from "./logic.js";

const REPO = "https://github.com/Forichok/decide";
const out = { target: "_blank", rel: "noopener" };

export function renderHeader(spec, env) {
  const g = spec.glossary;
  const high = spec.questions.filter((q) => q.stakes === "high").length;
  const count = progressOf(spec, env.answers || {});
  const estimateText = (minutes) => spec.budget ? t("meta.budget", minutes, spec.budget) : t("meta.minutes", minutes);
  const meta = [
    [t("progress.count", count.answered, count.total), ".count"],
    [estimateText(spec.estimateMin), ".estimate"],
    spec.sections.length && [t("meta.sections", spec.sections.length)],
    high && [t("meta.high", high), ".warn"],
  ].filter(Boolean);
  const linked = spec.questions.some(q => q.amends || q.plan?.previous);
  const actions = env.pending && !env.offline && env.currentId && !spec.swipe && !linked ? roundActions(env.currentId, spec.estimateMin) : null;
  const header = h(
    "header.top.question-top",
    {},
    eyebrow(env),
    roundTabs(env),
    env.planOnly ? h("div.plan-title", {},
      spec.task && spec.task !== spec.title && [h("span", {}, spec.task), h("span", { html: icon("right") })],
      h("h1.title", {}, spec.title)) : h("h1.title", {}, spec.title),
    h("div.meta-row", {}, meta.map(([text, cls = ""]) => h(`span.chip.static${cls}`, {}, text)),
      actions),
    !env.offline && presenceNote(env.listening !== false),
    spec.intro && h("div.intro.rich", { html: md(spec.intro, g) }),
    spec.recap && h("div.panel.recap", {}, h("div.panel-h", { html: `${icon("spark")}${t("recap")}` }), h("div.rich", { html: md(spec.recap, g) })),
    spec.leftOut?.length > 0 &&
      h(
        "details.panel.left-out",
        {},
        h("summary", {}, h("div.panel-h", { html: `${icon("chevron", "chev")}${t("budget.leftOut", spec.budget)} · ${spec.leftOut.length}` })),
        h("p.left-out-sub", {}, t("budget.sub")),
        h("ul.left-out-list", {}, spec.leftOut.map((q) => h("li", { html: mdInline(q.title, g) }))),
      ),
    spec.context && h("details.panel.context", {}, h("summary", {}, h("div.panel-h", { html: `${icon("chevron", "chev")}${t("context")}` })), h("div.rich", { html: md(spec.context, g) })),
    issueCards(spec),
    !(env.planOnly && spec.task) && journalPanel({ project: env.project }),
  );
  const estimate = header.querySelector(".estimate");
  header.setEstimate = (minutes) => {
    estimate.textContent = estimateText(minutes);
    actions?.setEstimate(minutes);
  };
  return header;
}

// Keep one presence line as the agent comes and goes between wait calls.
export function updatePresence(listening) {
  paintPresenceNote(document.querySelector(".presence-note"), listening);
}

// The line a user pastes into the agent's chat so it collects the answers (the same call the session-start notice names).
export const roundIdOnPage = () => new URLSearchParams(location.hash.slice(1)).get("r") || "";
export const pasteLine = (id) => t("listen.line", id);

// "The agent is waiting", or, when nobody is listening, that the answers are saved and what to paste.
export function presenceNote(listening) {
  const box = h("div.presence-note");
  paintPresenceNote(box, listening);
  return box;
}

function paintPresenceNote(box, listening) {
  if (!box) return;
  box.classList.toggle("live", listening);
  if (listening) return box.replaceChildren(h("span.pn-dot"), h("span", {}, t("listen.waiting")));
  const line = pasteLine(roundIdOnPage());
  box.replaceChildren(
    h("span.pn-dot"),
    // One line says what is true; the line to paste is one click away, for the few who want to hurry the agent.
    h(
      "details.pn-body",
      {},
      h("summary", {}, h("span", {}, t("listen.awayShort")), " ", h("span.pn-more", { title: t("listen.hurry"), html: icon("chevron") })),
      h("p", {}, t("listen.away")),
      h("p", {}, t("listen.hurryText")),
      h("div.paste-line", {}, h("code", {}, line), h("button.link-btn", { type: "button", onclick: () => navigator.clipboard?.writeText(line).catch(() => {}) }, t("listen.copy"))),
    ),
  );
}

// The mark: a dot and a stem make a "d". The dot takes the accent, the stem the text color.
const LOGO = `<svg viewBox="0 0 64 64"><circle cx="27" cy="40" r="17" fill="currentColor" class="dot"/><rect x="40" y="6" width="11" height="51" rx="5.5" fill="currentColor"/></svg>`;

export function eyebrow(env) {
  return h(
    "div.eyebrow",
    { class: [!env.offline && env.currentId && "with-thread", env.inbox?.count >= 2 && "with-rounds"].filter(Boolean).join(" ") },
    h("a.brand", { href: REPO, ...out, title: t("brand.title") }, h("span.logo", { "aria-hidden": "true", html: LOGO }), h("span", {}, "decide")),
    h("span.conn", { title: t("conn") }),
    h("span.spacer"),
    env.inbox && h("button.chip.ghost.inbox-btn", { type: "button", hidden: env.inbox.count < 2, "aria-label": t("inbox.open"), "aria-controls": "rail", "aria-haspopup": "dialog", onclick: env.inbox.toggle },
      h("span.inbox-label", {}, t("inbox.button", env.inbox.count)), h("span.inbox-icon", { html: icon("rounds"), "aria-hidden": "true" },
        h("span.inbox-number", {}, String(env.inbox.count)))),
    env.journal && h("button.icon-btn.jr-btn", { type: "button", title: t("journal.open"), "aria-label": t("journal.open"), html: icon("history"), onclick: env.journal }),
    h("a.icon-btn.gh", { href: REPO, ...out, title: t("brand.title"), "aria-label": t("brand.title"), html: icon("github") }),
    h("button.icon-btn.keys-btn", { type: "button", title: t("keys.button"), "aria-label": t("keys.label"), html: icon("keyboard"), onclick: env.help }),
    !env.offline && env.currentId && roundThreadButton(env.currentId),
    env.settings && h("button.icon-btn.settings-btn", { type: "button", title: t("settings4.open"), "aria-label": t("settings4.open"), html: icon("settings"), onclick: env.settings }),
    h("button.icon-btn.theme", { type: "button", title: t("theme.button"), "aria-label": t("theme.label"), html: icon(env.isDark() ? "sun" : "moon"), onclick: env.toggleTheme }),
  );
}

export function roundTabs(env) {
  if (!env.pending || env.pending.length < 2) return null;
  return h(
    "div.round-tabs",
    { role: "tablist" },
    env.pending.map((r) =>
      h(
        "button.round-tab",
        { type: "button", role: "tab", "aria-selected": String(r.id === env.currentId), onclick: () => env.switchTo(r.id) },
        h("span.rt-title", {}, r.title),
        h("span.rt-count", {}, String(r.count)),
      ),
    ),
  );
}

// Answered rounds of this project, newest first, minus the one on screen; hidden while empty.
export function journalPanel({ open = false, skip = null, project } = {}) {
  const list = h("div.jr-list");
  const search = h("input.jr-search", { type: "search", placeholder: t("journal.search"), "aria-label": t("journal.searchLabel") });
  const head = h("div.panel-h", { html: `${icon("history")}${t("journal.title")}` });
  const all = h("button.link-btn.jr-all", { type: "button", onclick: () => (location.hash = "journal") }, t("journal.open"));
  const box = h("details.panel.history", { hidden: true, open }, h("summary", {}, head), search, list, all);
  let timer = null;
  search.addEventListener("input", () => {
    clearTimeout(timer);
    timer = setTimeout(load, 250);
  });
  async function load() {
    const q = search.value.trim();
    try {
      const entries = (await getJournal(q, 30, { project, status: "live" })).entries.filter((e) => e.round !== skip);
      if (!q) {
        box.hidden = !entries.length;
        head.innerHTML = `${icon("history")}${t("journal.title")} · ${entries.length >= 30 ? "30+" : entries.length}`;
      }
      list.replaceChildren(...(entries.length ? entries.map(journalItem) : [h("p.jr-empty", {}, t("journal.empty"))]));
    } catch {
      box.hidden = true;
    }
  }
  load();
  return box;
}

function journalItem(item) {
  return h(
    "div.hist-item",
    {},
    h("div.hist-title", {}, item.title, h("span.hist-when", {}, when(item.at))),
    item.records?.some(r => r.plan || r.value)
      ? item.records.map(r => h("div.hist-answer", {}, h("b", {}, r.title), " · ", recordText(r, t)))
      : item.digest && h("pre.hist-digest", {}, item.digest),
  );
}

export function credit() {
  return h("p.credit", {}, h("span", {}, t("credit.text")), h("a", { href: REPO, ...out, html: `${icon("star")}${t("credit.star")}` }));
}

export function renderIdle(env) {
  return h(
    "section.done-view",
    {},
    eyebrow(env),
    h(
      "div.done-card",
      {},
      h("div.ring.idle", { html: icon("spark") }),
      h("h2", {}, t("idle.title")),
      env.idleError && h("p.done-sub.idle-error", { role: "alert" }, env.idleError),
      h("p.done-sub", {}, env.connected ? t("idle.sub") : t("idle.ended")),
    ),
    journalPanel({ open: true }),
    credit(),
  );
}

export function when(iso) {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const today = d.toDateString() === new Date().toDateString();
  const opts = today ? { hour: "2-digit", minute: "2-digit" } : { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" };
  return d.toLocaleString(lang === "ru" ? "ru-RU" : undefined, opts);
}
