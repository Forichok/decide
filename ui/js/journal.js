// journal.js — the #journal page: every decision of this project, newest
// first, with search and filters (questions / swipe, live / superseded).

import { receipt } from "./receipt.js";
import { h, icon } from "./dom.js";
import { t, lang } from "./i18n.js";
import { recordText } from "./record-text.js";
import { getJournal, getMap, reviseAnswer } from "./net.js";
import { credit, eyebrow, when } from "./header.js";
import { paintMap } from "./map.js";

const FILTERS = {
  mode: ["", "questions", "swipe", "review", "visual"],
  status: ["all", "live", "superseded"],
};

export function renderJournal(env) {
  const state = { q: "", mode: "", status: "all", view: "list", project: "" };
  const mapBox = h("div.jp-map", { hidden: true });
  const views = h(
    "div.jp-filter",
    { role: "group", "aria-label": t("journalPage.view") },
    ["list", "map"].map((v) =>
      h("button.chip", {
        type: "button",
        "aria-pressed": String(state.view === v),
        onclick: (e) => {
          state.view = v;
          for (const b of e.currentTarget.parentNode.children) b.setAttribute("aria-pressed", String(b === e.currentTarget));
          list.hidden = v === "map";
          mapBox.hidden = v === "list";
          filters.hidden = v === "map";
          if (v === "map") paintMap(mapBox, { project: state.project });
        },
      }, t(`journalPage.view.${v}`)),
    ),
  );
  const list = h("div.jp-list", { "aria-live": "polite" });
  const count = h("span.jp-count");
  const search = h("input.jr-search.jp-search", { type: "search", placeholder: t("journal.search"), "aria-label": t("journal.searchLabel") });
  let timer = null;
  search.addEventListener("input", () => {
    clearTimeout(timer);
    timer = setTimeout(() => {
      state.q = search.value.trim();
      load();
    }, 250);
  });

  const group = (key) =>
    h(
      "div.jp-filter",
      { role: "group", "aria-label": t(`journalPage.${key}`) },
      FILTERS[key].map((value) =>
        h(
          "button.chip",
          {
            type: "button",
            "aria-pressed": String(state[key] === value),
            onclick: (e) => {
              state[key] = value;
              for (const b of e.currentTarget.parentNode.children) b.setAttribute("aria-pressed", String(b === e.currentTarget));
              load();
            },
          },
          t(`journalPage.${key}.${value || "all"}`),
        ),
      ),
    );

  let seq = 0;
  async function load() {
    const mine = ++seq;
    try {
      const { entries } = await getJournal(state.q, 200, { mode: state.mode, status: state.status, project: state.project });
      if (mine !== seq) return;
      count.textContent = t("journalPage.count", entries.length);
      list.replaceChildren(...(entries.length ? byDay(entries) : [h("p.jr-empty", {}, t(state.q || state.mode || state.status !== "all" ? "journal.empty" : "journalPage.none"))]));
    } catch {
      if (mine === seq) list.replaceChildren(h("p.jr-empty", {}, t("journalPage.failed")));
    }
  }
  load();

  // The project switch: the projects come from the map route (it lists the owners of every decision).
  const projectBox = h("div.jp-filter.jp-projects", { role: "group", "aria-label": t("journalPage.project"), hidden: true });
  const heading = h("h1.title.jp-title-main", {}, t("journalPage.title"));
  let names = new Map();
  const retitle = () => {
    if (names.size < 2) return;
    heading.textContent = state.project ? t("journalPage.titleOne", names.get(state.project) || state.project) : t("journalPage.titleAll");
  };
  const setProject = (value) => {
    state.project = value;
    retitle();
    for (const b of projectBox.children) b.setAttribute("aria-pressed", String(b.dataset.project === value));
    load();
    if (state.view === "map") paintMap(mapBox, { project: value });
  };
  getMap()
    .then(({ projects = [] }) => {
      if (projects.length < 2) return;
      names = new Map(projects.map((p) => [p.project, p.name]));
      retitle();
      projectBox.replaceChildren(
        ...[{ project: "", name: t("journalPage.project.all") }, ...projects].map((p) =>
          h("button.chip", { type: "button", "data-project": p.project, title: p.project, "aria-pressed": String(p.project === state.project), onclick: () => setProject(p.project) }, p.name),
        ),
      );
      projectBox.hidden = false;
    })
    .catch(() => {});
  const filters = h("div.jp-filters", {}, group("mode"), group("status"));

  return h(
    "section.journal-view",
    {},
    eyebrow(env),
    h("button.link-btn.jp-back", { type: "button", onclick: env.leaveJournal, html: `${icon("left")}${t(env.pending?.length ? "journalPage.back" : "journalPage.home")}` }),
    heading,
    h("p.jp-sub", {}, t("journalPage.sub"), " ", count),
    search,
    h("div.jp-filters", {}, views, projectBox),
    filters,
    list,
    mapBox,
    credit(),
  );
}

function record(entry, row) {
  const err = h("span.tf-warn", { role: "alert" });
  const button = h("button.link-btn", { type: "button", onclick: async () => {
    button.disabled = true;
    try {
      const { id } = await reviseAnswer(entry.project, row.id, lang);
      location.hash = "r=" + id;
    } catch (e) {
      err.textContent = e.status === 409 ? t("journalPage.reviseError") : e.message;
      button.disabled = false;
    }
  } }, t("journalPage.revise"));
  const active = entry.project && !entry.superseded && !row.superseded && !row.proposed && !row.plan && row.answer && row.answer !== "—" && (!row.flag || row.flag === "delegate");
  return h("div.jp-record", { dataset: { decision: row.id } },
    h("b", {}, row.title),
    h("span.jp-answer", {}, recordText(row, t)),
    row.superseded && h("span.tf-before", {}, t("journalPage.previous"), " · ", row.superseded.by),
    row.amends && h("span.tf-before", {}, t("journalPage.revision"), " · ", row.amends),
    row.proposed && h("span.tf-before", {}, t("journalPage.unchanged")),
    active && button, err);
}

function rawBrief(entry) {
  const digest = h("pre.hist-digest", { hidden: Boolean(entry.records?.length) }, entry.digest);
  if (!digest.hidden) return digest;
  const toggle = h("button.link-btn.jp-raw", {
    type: "button", "aria-expanded": "false", onclick: () => {
      digest.hidden = !digest.hidden;
      toggle.setAttribute("aria-expanded", String(!digest.hidden));
    },
  }, t("journalPage.raw"));
  return [toggle, digest];
}

function item(e) {
  const s = e.superseded;
  return h(
    `article.jp-item${s ? ".superseded" : ""}`,
    {},
    h(
      "div.jp-head",
      {},
      h("h2.jp-title", {}, e.title),
      h("span.badge.jp-mode", {}, t(`journalPage.mode.${FILTERS.mode.includes(e.mode) ? e.mode : "questions"}`)),
      s && h("span.badge.jp-old", { title: s.reason || "" }, t("journalPage.superseded")),
    ),
    h("div.jp-meta", {}, h("span", {}, when(e.at)), e.task && h("b", {}, e.task), h("code", { title: t("journalPage.roundId") }, e.round)),
    e.receipt && receipt(e.receipt),
    s && h("p.jp-why", {}, s.by ? t("journalPage.by", s.by) : t("journalPage.noLonger"), s.reason ? ` ${s.reason}` : ""),
    e.digest && h("details.jp-digest", {}, h("summary", { html: `${icon("chevron", "chev")}${t("journalPage.answers", (e.questions || []).length)}` }),
      (e.records || []).map(r => record(e, r)),
      rawBrief(e)),
    e.outcomes?.map(proof),
  );
}

function proof(row) {
  const name = row.status === "met" && row.gap ? "open" : row.status || "reported";
  return h("div.jp-record", {},
    h("b", {title:row.decision}, row.title || row.decision),
    h("div.tf-result", {class:name},
      h("span.tf-label", {}, t("flow." + name)),
      h("strong", {}, row.result),
      row.gap && h("span.tf-warn", {}, t("flow." + row.gap)),
      (row.version || row.check) && h("span.tf-check", {},
        row.check && [h("b", {}, t("flow.check")), " · ", row.check],
        row.gap !== "version" && row.exit != null && [" · ", t("cr.exit", row.exit)],
        row.version && [row.check && " · ", h("code", {title:row.version}, row.version.slice(0, 10))]),
      row.at && h("code", {}, row.at)));
}

// The entries under a heading per day, newest first (the server sends them in that order).
function byDay(entries) {
  const out = [];
  const format = new Intl.DateTimeFormat(lang === "ru" ? "ru-RU" : undefined, { day: "numeric", month: "long", year: "numeric" });
  let day = null;
  for (const e of entries) {
    const date = new Date(e.at);
    // The local date on the heading can differ from the UTC date in the journal.
    const label = Number.isNaN(date.getTime()) ? String(e.at || "").slice(0, 10) : format.format(date);
    if (label !== day) {
      day = label;
      out.push(h("h2.jp-day", {}, day));
    }
    out.push(item(e));
  }
  return out;
}
