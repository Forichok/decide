import { h, $, $$ } from "../dom.js";
import { md } from "../md.js";
import { inlineImage } from "./model.js";
import { safeLink } from "./links.js";
import { action, brand, glyph, keyText, link, meta, person, titleOf, word } from "./parts.js";

function rich(text) {
  const block = h("div.rich", { html: md(text) });
  for (const a of $$("a", block)) if (!safeLink(a.getAttribute("href"))) a.replaceWith(a.textContent);
  return block;
}

function copyButton(key) {
  const button = action("copy", "copy", async () => {
    let ok = false;
    try {
      await navigator.clipboard.writeText(key.textContent);
      ok = true;
    } catch {
      const selection = window.getSelection();
      selection.selectAllChildren(key);
      try { ok = document.execCommand("copy"); } catch {}
      if (ok) selection.removeAllRanges();
    }
    const label = word(ok ? "copied" : "copyFailed");
    button.replaceChildren(glyph(ok ? "check" : "alert"));
    button.setAttribute("aria-label", label);
    button.title = label;
    note.textContent = label;
    clearTimeout(timer);
    timer = setTimeout(() => {
      button.replaceChildren(glyph("copy"));
      button.setAttribute("aria-label", word("copy"));
      button.title = word("copy");
      note.textContent = "";
    }, 1700);
  });
  const note = h("span.issue-feedback", { role: "status" });
  let timer;
  return [button, note];
}

function details(name, content, count) {
  return h("details.issue-" + name, { dataset: { section: name } },
    h("summary", {}, word(name), count && " · " + count), content);
}

function facts(issue) {
  const rows = [];
  if (issue.author) rows.push([word("author"), person(issue.author)]);
  for (const key of ["components", "sprint", "epic", "release", "milestone", "points", "estimate", "spent", "created", "updated", "due"]) {
    const value = issue[key];
    if (value != null && (!Array.isArray(value) || value.length)) rows.push([word(key), Array.isArray(value) ? value.join(", ") : value]);
  }
  for (const { label, value } of issue.fields || []) rows.push([label, value]);
  if (!rows.length) return null;
  return details("facts", h("dl", {}, rows.map(([name, value]) => [h("dt", {}, name), h("dd", {}, value)])));
}

function analysis(agent) {
  if (!agent) return null;
  const rows = ["reason", "recommendation", "rationale", "risks", "dependencies", "duplicates", "context"]
    .filter(k => Array.isArray(agent[k]) ? agent[k].length : agent[k]);
  if (!rows.length && !agent.summary) return null;
  return h("aside.issue-agent", {}, h("h3", {}, glyph("star"), word("agent")), agent.summary && h("p", {}, agent.summary),
    rows.map(k => Array.isArray(agent[k])
      ? [h("b", {}, word(k)), h("ul", {}, agent[k].map(text => h("li", {}, text)))]
      : h("p", {}, h("b", {}, word(k)), " ", agent[k])));
}

const kinds = new Set(["parent", "subtask", "blocks", "blockedBy", "related", "duplicate"]);

function body(issue, catalogue, follow) {
  const { criteria, labels, progress, relations, changes, attachments, comments } = issue;
  return h("div.issue-content", {},
    h("h2", { tabindex: "-1" }, titleOf(issue)),
    meta(issue),
    progress && h("div.issue-progress", {}, progress.total > 0 && h("progress", { "aria-label": word("progress"), value: progress.done, max: progress.total }),
      progress.done + " / " + progress.total),
    issue.description && rich(issue.description),
    criteria?.length > 0 && h("section.issue-criteria", {}, h("h3", {}, word("criteria")), h("ol", {}, criteria.map(line => h("li", {}, line)))),
    analysis(issue.agent),
    relations?.length > 0 && h("section.issue-relations", {}, h("h3", {}, word("relations")), relations.map(rel => {
      const target = catalogue.get(rel.ref);
      const kind = kinds.has(rel.kind) ? word(rel.kind) : rel.kind;
      const title = target?.title || rel.title, key = target?.key || rel.key;
      const label = [h("span.issue-kind", {}, kind), target && brand(target, true), keyText(key), h("span.issue-rel-title", {}, title || (!key && (rel.ref || rel.url)))];
      if (!target) return link(rel.url, label, "issue-relation");
      return h("button.issue-relation", { type: "button", dataset: { ref: rel.ref }, onclick: event => follow(rel.ref, event.currentTarget) }, label, glyph("right"));
    })),
    labels?.length > 0 && h("div.issue-tags", {}, labels.map(text => h("span", {}, text))),
    facts(issue),
    changes?.length > 0 && h("section.issue-changes", {}, h("h3", {}, word("changes")), changes.map(c => link(c.url, c.label))),
    attachments?.length > 0 && details("attachments", attachments.map(a =>
      h("div.issue-file", {}, link(a.url, [glyph("clip"), a.name]), inlineImage(a.image) && h("img", { alt: a.name, src: a.image }))), attachments.length),
    comments?.length > 0 && details("comments", comments.map(c =>
      h("div.issue-comment", {}, (c.author || c.date) && h("div", {}, person(c.author), c.date), rich(c.text))), comments.length),
  );
}

// Both the embedded collection and the modal reuse this reader. A history entry
// stores UI state only. Follow a cycle or go back after an update to see fresh data.
export function createReader({ catalogue, ask }, { backToList, overlay, close, neighbors } = {}) {
  const el = h("article.issue-detail", { hidden: true, "aria-label": word("issue") });
  const history = [];
  const controls = "button, a, summary, h2";
  const snapshot = (target = document.activeElement) => ({
    id: el.dataset.issue, top: el.scrollTop, focus: $$(controls, el).indexOf(target),
    ref: target?.dataset?.ref, action: target?.dataset?.action,
    expanded: $$("details[open]", el).map(d => d.dataset.section),
  });

  function back() {
    const previous = history.pop();
    if (previous) draw(previous.id, previous);
    else (backToList || close)();
  }
  function follow(id, target) {
    history.push(snapshot(target));
    draw(id);
    focus();
  }
  function focus(section) {
    const target = section === "comments" ? $(".issue-comments", el) : section === "changes" ? $(".issue-changes", el) : null;
    if (target) {
      if (section === "comments") target.open = true;
      const heading = $("summary, h3", target);
      if (heading.tagName === "H3") heading.tabIndex = -1;
      heading.focus({ preventScroll: true });
      // The sticky toolbar wraps onto multiple rows on a phone. Scroll this
      // reader alone and leave its section heading below the measured bar.
      el.scrollTop += heading.getBoundingClientRect().top - $(".issue-bar", el).getBoundingClientRect().bottom - 12;
      return;
    }
    $("h2", el)?.focus({ preventScroll: true });
  }
  function draw(id, state) {
    const issue = catalogue.get(id);
    if (!issue) return;
    const prev = catalogue.get(history.at(-1)?.id);
    const backLabel = prev ? prev.key || titleOf(prev) : word("list");
    const key = keyText(issue.key);
    const bar = h("div.issue-bar", {},
      (prev || overlay?.()) && action("back", "left", back, backLabel, backLabel),
      brand(issue), issue.tracker, issue.project && h("span.issue-project", {}, issue.project),
      key, key && copyButton(key),
      safeLink(issue.url) && link(issue.url, word("source"), "issue-source"),
      h("span.issue-space"),
      ask && action("ask", "chat", () => { close?.(); ask(issue); }, word("ask"), word("ask")),
      !prev && neighbors?.(id),
      close && action("close", "x", close),
    );
    el.dataset.issue = id;
    el.hidden = false;
    el.replaceChildren(bar, body(issue, catalogue, follow));
    if (state) {
      for (const d of $$("details", el)) d.open = state.expanded.includes(d.dataset.section);
      if (state.focus >= 0) {
        const items = $$(controls, el);
        const same = items.find(item => (state.ref && state.ref === item.dataset.ref) || (state.action && state.action === item.dataset.action));
        (same || items[state.focus])?.focus({ preventScroll: true });
      }
    }
    el.scrollTop = state?.top || 0;
  }
  return {
    el, focus, back,
    get linked() { return history.length > 0; },
    show(id) { history.length = 0; draw(id); },
    update() { if (!el.hidden) draw(el.dataset.issue, snapshot()); },
    hide() { history.length = 0; el.hidden = true; el.replaceChildren(); },
  };
}
