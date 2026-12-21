import { h, $ } from "../dom.js";
import { field, selectIssues } from "./model.js";
import { action, brand, glyph, keyText, person, priority, status, titleOf, word } from "./parts.js";
import { createReader } from "./reader.js";

const filters = ["status", "tracker", "assignee", "type", "priority", "project"];
const ordering = ["key", "title", ...filters, "updated", "due"];

function entry(issue, table, choose) {
  const head = h("span.issue-id", { title: issue.tracker }, brand(issue, true), keyText(issue.key));
  const name = h("span.issue-name", {}, issue.title || (!issue.key && titleOf(issue)));
  const attrs = { type: "button", dataset: { issue: issue.id }, onclick: () => choose(issue.id), tabindex: "-1" };
  return table
    ? h("button.issue-entry", attrs, head, name, h("span", {}, status(issue)), h("span", {}, priority(issue.priority)), h("span", {}, person(issue.assignee)))
    : h("button.issue-entry", attrs, h("span.issue-row", {}, head, status(issue)), name);
}

export function createCollection(round) {
  const narrow = matchMedia("(max-width: 600px)");
  let table = false, current, rows = [];
  const entries = new Map();
  const overlay = () => table || narrow.matches;
  const reader = createReader(round, { overlay, backToList, neighbors });

  const el = h("section.issue-collection.media-stop", { "aria-label": word("list") });
  const list = h("div.issue-list", { role: "region", "aria-label": word("results") });
  const count = h("span.issue-count", { role: "status" });
  const stats = h("div.issue-stats");
  const search = h("input", { type: "search", placeholder: word("search"), "aria-label": word("search"), oninput: () => apply() });
  const selects = {};
  for (const key of [...filters, "group", "sort"]) {
    selects[key] = h("select", { name: key, "aria-label": word(key), onchange: () => apply() });
  }
  const split = action("split", "split", () => layout(false), word("split"), word("splitLabel"));
  const grid = action("table", "table", () => layout(true), word("table"), word("table"));
  const advanced = h("div.issue-filters", { hidden: true, id: "issue-filters" }, filters.slice(1).map(k => selects[k]),
    selects.group, selects.sort, action("reset", "undo", reset, word("reset"), word("reset")));
  const filter = action("filter", "filter", () => {
    advanced.hidden = !advanced.hidden;
    filter.setAttribute("aria-expanded", String(!advanced.hidden));
    reveal();
  }, word("filter"), word("filter"));
  filter.setAttribute("aria-controls", advanced.id);
  filter.setAttribute("aria-expanded", "false");
  const tools = h("div.issue-tools", {},
    h("label.issue-search", {}, glyph("search"), search, h("kbd", {}, "/")),
    count, selects.status, filter, h("div.issue-switch", { role: "group", "aria-label": word("view") }, split, grid), advanced);
  const footer = h("div.issue-footer", {}, stats, h("span", {}, word("keys")));
  const shade = h("div.issue-shade", { onclick: reader.back });
  const workspace = h("div.issue-workspace", {}, list, shade, reader.el);
  el.append(tools, workspace, footer);

  function options() {
    const issues = [...round.catalogue.values()];
    for (const [key, select] of Object.entries(selects)) {
      const was = select.value;
      const isFilter = filters.includes(key);
      const keys = key === "group" ? filters : ordering;
      const available = isFilter
        ? [...new Set(issues.map(issue => field(issue, key)).filter(Boolean))].sort((a, b) => a.localeCompare(b))
        : keys.filter(k => issues.some(issue => field(issue, k)));
      if (was && !available.includes(was)) available.push(was);
      select.hidden = !available.length;
      const label = key === "status" ? "allStatuses" : key;
      select.replaceChildren(new Option(word(label), ""), ...available.map(k => new Option(isFilter ? k : word(k), k)));
      select.value = was;
    }
  }

  function reset() {
    search.value = "";
    for (const select of Object.values(selects)) select.value = "";
    apply();
    search.focus();
  }

  // Scroll only the inner list. The overlay never changes its height or
  // removes its rows, even when the phone hides the search and statistics.
  function reveal() {
    const row = entries.get(current);
    if (!row || !el.isConnected) return;
    const rect = row.getBoundingClientRect(), bounds = list.getBoundingClientRect();
    const top = bounds.top + ($(".issue-columns", list)?.offsetHeight || 0);
    if (rect.top < top || rect.height > bounds.bottom - top) list.scrollTop += rect.top - top;
    else if (rect.bottom > bounds.bottom) list.scrollTop += rect.bottom - bounds.bottom;
  }

  function sync() {
    const reading = overlay() && !reader.el.hidden;
    list.inert = reading;
    tools.inert = reading && narrow.matches;
    el.classList.toggle("issue-reading", reading);
    for (const [id, row] of entries) {
      row.tabIndex = id === current ? 0 : -1;
      row.setAttribute("aria-current", String(id === current && !reader.el.hidden));
    }
  }

  function apply(update = false) {
    const hadFocus = list.contains(document.activeElement);
    const previous = list.scrollTop;
    const values = {};
    for (const [key, select] of Object.entries(selects)) {
      values[key] = select.value;
      select.classList.toggle("active", !!select.value);
    }
    const { sort, group, ...wanted } = values;
    filter.classList.toggle("active", !!(sort || group || filters.slice(1).some(k => wanted[k])));
    const issues = [...round.catalogue.values()];
    const result = selectIssues(issues, { query: search.value, filters: wanted, sort, group });
    rows = result.rows;
    count.textContent = rows.length === issues.length ? rows.length : rows.length + " / " + issues.length;
    stats.replaceChildren(...Array.from(result.counts, ([value, n]) =>
      h("span", {}, status(rows.find(x => x.status === value)), h("strong", {}, n))));

    entries.clear();
    const parts = [];
    if (!rows.length) parts.push(h("div.issue-empty", {}, word("empty"), action("reset", "undo", reset, word("reset"), word("reset"))));
    else if (table) parts.push(h("div.issue-columns", {}, ["issue", "title", "status", "priority", "assignee"].map(key => h("span", {}, word(key)))));
    let last;
    for (const issue of rows) {
      if (group && last !== field(issue, group)) {
        last = field(issue, group);
        parts.push(h("div.issue-category", {}, last || word("missing"), " · ", result.groups.get(last)));
      }
      const row = entry(issue, table, choose);
      entries.set(issue.id, row);
      parts.push(row);
    }
    list.replaceChildren(...parts);
    const keep = entries.has(current);
    if (!keep) current = rows[0]?.id;
    if (!current || (overlay() && (!update || !keep || reader.el.hidden))) reader.hide();
    else if (keep && !reader.el.hidden && (update || !reader.linked)) reader.update();
    else reader.show(current);
    sync();
    list.scrollTop = keep ? previous : 0;
    if (hadFocus) (entries.get(current) || search).focus({ preventScroll: true });
    if (!update || hadFocus) reveal();
  }

  function choose(id, scroll = false) {
    if (!entries.has(id)) return;
    current = id;
    if (scroll || !overlay()) reveal();
    reader.show(id);
    sync();
    if (overlay()) reader.focus();
    else entries.get(id).focus({ preventScroll: true });
  }
  function backToList() {
    if (overlay()) reader.hide();
    sync();
    entries.get(current)?.focus({ preventScroll: true });
  }
  function step(delta) {
    if (reader.linked) return;
    const index = rows.findIndex(issue => issue.id === current);
    const next = rows[index + delta];
    if (index < 0 || !next) return;
    if (reader.el.hidden) {
      current = next.id;
      sync();
      reveal();
      entries.get(current).focus({ preventScroll: true });
    } else choose(next.id, true);
  }
  function neighbors(id) {
    if (rows.length < 2) return null;
    const prev = action("prev", "up", () => step(-1));
    const next = action("next", "down", () => step(1));
    prev.disabled = rows[0].id === id;
    next.disabled = rows.at(-1).id === id;
    return [prev, next];
  }
  function layout(value) {
    table = value;
    el.classList.toggle("issue-table", table);
    split.setAttribute("aria-pressed", String(!table));
    grid.setAttribute("aria-pressed", String(table));
    apply();
  }
  function resize() {
    if (!overlay() && reader.el.hidden && current) reader.show(current);
    if (overlay() && !table && !reader.el.contains(document.activeElement) && !reader.linked) reader.hide();
    reader.update();
    sync();
    reveal();
  }
  function keydown(e) {
    if (!el.isConnected || (e.target !== document.body && !el.contains(e.target))) return;
    if (e.ctrlKey || e.metaKey || e.altKey || e.shiftKey || e.isComposing || e.defaultPrevented) return;
    if (e.target === search && e.key === "Enter") choose(current, true);
    else if (e.target.matches("input, select, textarea")) return;
    else if (e.key === "Escape" && !reader.el.hidden) reader.back();
    else if (e.key === "/") {
      if (narrow.matches && !reader.el.hidden) backToList();
      search.focus();
    } else if (e.key === "ArrowUp" || e.key === "ArrowDown") {
      if (reader.linked) return;
      if (reader.el.hidden && !list.contains(e.target)) entries.get(current)?.focus();
      else step(e.key === "ArrowDown" ? 1 : -1);
    } else return;
    e.preventDefault();
  }
  document.addEventListener("keydown", keydown);
  narrow.addEventListener("change", resize);
  options();
  layout(false);
  return {
    el,
    update() { options(); apply(true); },
    destroy() {
      document.removeEventListener("keydown", keydown);
      narrow.removeEventListener("change", resize);
    },
  };
}
