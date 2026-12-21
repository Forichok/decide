import { h, iconEl } from "../dom.js";
import { t } from "../i18n.js";
import { inlineImage } from "./model.js";
import { safeLink } from "./links.js";

export const word = key => t("issue." + key);
export const stop = event => event.stopPropagation();

const paths = {
  split: "M3 4h18v16H3zM10 4v16",
  table: "M3 4h18v16H3zM3 9h18M3 14h18M10 9v11",
  filter: "M3 6h18M6 12h12M9 18h6",
  copy: "M8 8h12v13H8zM15 5V3H4v13h1",
  priority: "M5 19v-4M12 19v-9M19 19V5",
  book: "M3 5q5-2 9 1 4-3 9-1v15q-5-2-9 0-5-2-9 0ZM12 6v14",
  branch: "M6 3a2 2 0 1 1-.01 0M18 3a2 2 0 1 1-.01 0M6 17a2 2 0 1 1-.01 0M6 7v10m12-10v2c0 3-3 4-6 4s-6 1-6 4",
  bug: "M7 12a5 5 0 1 1 10 0v4a5 5 0 0 1-10 0zM9 7 6 3M15 7l3-4M7 13H3M17 13h4M7 17l-3 3M17 17l3 3M7 9 4 7M17 9l3-2",
  task: "M3 4h18v16H3zM8 12l3 3 5-6",
  active: "M12 3a9 9 0 1 1-.01 0M12 7v10a5 5 0 0 0 0-10",
  todo: "M12 3a9 9 0 1 1-.01 0",
  blocked: "M12 3a9 9 0 1 1-.01 0M8 12h8",
  done: "M12 3a9 9 0 1 1-.01 0M8 12l3 3 5-6",
};
export const glyph = name => Object.hasOwn(paths, name)
  ? h("span.i-wrap", { html: `<svg class="i" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${paths[name]}"/></svg>` })
  : iconEl(name);

export function action(name, symbol, onclick, label = word(name), text = "") {
  return h("button.issue-action", { type: "button", title: label, "aria-label": label, dataset: { action: name }, onclick },
    glyph(symbol), text && h("span", {}, text));
}

export function link(url, label, cls = "issue-link") {
  return safeLink(url)
    ? h("a." + cls, { href: url, target: "_blank", rel: "noopener noreferrer" }, label, glyph("pointer"))
    : h("span." + cls, {}, label);
}

function badge(cls, name, image, fallback) {
  const attrs = { title: name, "aria-hidden": "true", dataset: { swatch: name?.codePointAt(0) % 4 } };
  if (inlineImage(image)) return h("img." + cls, { ...attrs, src: image, alt: "" });
  return h("span." + cls, attrs, fallback);
}

export function brand({ tracker, icon }, announce = false) {
  if (!tracker && !icon) return null;
  const mark = badge("issue-brand", tracker, icon, tracker === "GitHub" ? glyph("github") : [...(tracker || "")][0]);
  return announce && tracker ? [mark, h("span.issue-sr", {}, tracker)] : mark;
}

export function person(p) {
  if (!p) return null;
  const initials = p.name.split(/\s+/).slice(0, 2).map(part => [...part][0]).join("");
  return h("span.issue-person", { title: p.name }, badge("issue-avatar", p.name, p.avatar, initials), h("span", {}, p.name));
}

export const keyText = key => key && h("span.issue-key", {}, key);
export const titleOf = issue => issue.title || issue.key || issue.id;
export function status({ status, statusGroup }) {
  if (!status) return null;
  const symbol = statusGroup === "review" ? "clock" : statusGroup === "cancelled" ? "x" : statusGroup || "todo";
  return h("span.issue-status", { title: status, dataset: { state: statusGroup || "" } }, glyph(symbol), h("span", {}, status));
}
export const priority = value => value && h("span.issue-priority", { title: word("priority") }, glyph("priority"), value);

export function meta(issue) {
  const bug = /^(bug|defect|ошибка|баг)$/i.test(issue.type);
  return h("span.issue-meta", {}, status(issue), priority(issue.priority),
    issue.type && h("span.issue-type", {}, glyph(bug ? "bug" : "task"), issue.type), person(issue.assignee));
}

export function cardContent(issue, catalogue, { compact, criteria, focus }) {
  if (focus) {
    return [
      h("span.issue-id", {}, brand(issue, true), issue.project && h("span.issue-project", {}, issue.project),
        keyText(issue.key || issue.id), glyph("right")),
      h("span.issue-meta", {}, status(issue), priority(issue.priority)),
      issue.title && h("span.issue-name", {}, issue.title),
    ].filter(Boolean);
  }
  const blocker = issue.relations?.find(r => r.kind === "blockedBy");
  const source = blocker && catalogue.get(blocker.ref);
  const label = source?.key || blocker?.key || source?.title || blocker?.title || blocker?.ref || blocker?.url;
  const heading = h("span.issue-id", {}, brand(issue, compact), !compact && issue.tracker,
    keyText(issue.key), !compact && issue.project && h("span.issue-project", {}, issue.project));
  return [
    heading,
    (issue.title || !issue.key) && h("span.issue-name", {}, titleOf(issue)),
    !compact && meta(issue),
    !compact && label && h("span.issue-blocker", {}, glyph("blocked"), word("blockedBy"), " ", label),
    criteria && issue.criteria?.length > 0 && h("span.issue-criteria", {}, h("b", {}, word("criteria")),
      issue.criteria.map((line, i) => h("span", {}, (i + 1) + ". ", line))),
    glyph("right"),
  ].filter(Boolean);
}
