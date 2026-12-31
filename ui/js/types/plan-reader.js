// Readable Markdown with a reversible mapping to the original source.
// Never parse HTML, resolve URLs, or execute directives in an agent's plan.
// Hidden delimiters remain text nodes so Range.toString() counts their units.
import { h } from "../dom.js";

const token = s => h("span", { hidden: true }, s);

function inline(text, from, spans) {
  const parts = [];
  let pos = 0;
  for (const match of text.matchAll(/(\*\*|__|\x60)([^\r\n]+?)\1/g)) {
    const [whole, marker, value] = match;
    const start = from + match.index + marker.length;
    spans.push({ start, end: start + value.length, size: marker.length });
    parts.push(text.slice(pos, match.index), token(marker),
      h(marker.length === 2 ? "strong" : "code", {}, value), token(marker));
    pos = match.index + whole.length;
  }
  return [...parts, text.slice(pos)];
}

export function planReader(source, select, t, navigate) {
  const text = source.value;
  // Large sources and mostly plain text are best served by the native control.
  if (!/(^|\n) {0,3}(?:#{1,6}|[-+*])\s|\*\*|\x60/.test(text)) return null;
  const lines = text.split("\n");
  if (lines.length > 800 || text.length > 32000) return null;
  let fence, from = 0;
  const spans = [];
  const page = h("div.plan-reading", { tabindex: "0", role: "region", "aria-label": t("plan.readToggle") });
  for (const [i, line] of lines.entries()) {
    const offset = from;
    from += line.length + 1;
    if (i) page.append("\n");
    const mark = /^ {0,3}(\x60{3,}|~{3,})/.exec(line)?.[1];
    if (mark) {
      if (!fence) fence = mark;
      else if (mark.startsWith(fence)) fence = null;
      page.append(h("div.plan-code-line", {}, line));
      continue;
    }
    const bullet = !fence && /^ {0,3}([-+*])\s+/.exec(line);
    const heading = !fence && /^ {0,3}(#{1,6})\s+/.exec(line);
    const prefix = (bullet || heading)?.[0] || "";
    const kind = fence ? ".plan-code-line" : bullet ? ".plan-bullet" : heading ? ".plan-section" : ".plan-line-text";
    const attrs = heading ? { role: "heading", "aria-level": String(heading[1].length) } : {};
    page.append(h("div" + kind, attrs, prefix && token(prefix), fence ? line : inline(line.slice(prefix.length), offset + prefix.length, spans)));
  }
  // Fall back to the original if normalization in a browser changes any byte.
  if (page.textContent !== text) return null;
  page.readSelection = () => {
    const selection = document.getSelection();
    if (page.hidden || !selection?.rangeCount || selection.isCollapsed) return;
    const range = selection.getRangeAt(0);
    if (!page.contains(range.commonAncestorContainer)) return;
    const prefix = document.createRange();
    prefix.selectNodeContents(page);
    prefix.setEnd(range.startContainer, range.startOffset);
    let start = prefix.toString().length;
    const selected = range.toString();
    let end = start + selected.length;
    if (!selected.trim() || text.slice(start, end) !== selected) return;
    // Keep both delimiters when the selection includes a whole formatted
    // span and its neighbour. Selecting only the word preserves its styling.
    let partial = false;
    for (const span of spans) {
      if (start === span.start && end > span.end) start -= span.size;
      else if (start > span.start && start < span.end && end > span.end) partial = true;
      if (end === span.end && start < span.start) end += span.size;
      else if (end > span.start && end < span.end && start < span.start) partial = true;
    }
    if (source.selectionStart !== start || source.selectionEnd !== end)
      source.setSelectionRange(start, end);
    select(partial);
  };
  const button = h("button.chip.ghost.plan-mode-switch", { type:"button", onclick: () => setSource(source.hidden) });
  function setSource(raw, focus = true) {
    source.hidden = !raw;
    page.hidden = raw;
    button.textContent = t(raw ? "plan.readToggle" : "plan.sourceToggle");
    if (focus) (raw ? source : page).focus({ preventScroll: true });
  }
  // Native keyboard selection works across paragraphs and inside markup.
  page.addEventListener("keydown", event => {
    if (!event.shiftKey || !["ArrowRight", "ArrowLeft", "Home", "End"].includes(event.key)) return;
    if (event.altKey || event.isComposing || (event.ctrlKey && event.key.startsWith("Arrow"))) return;
    setSource(true);
    navigate(source, event);
    select();
  });
  setSource(false, false);
  return { page, button, showSource: () => setSource(true) };
}
