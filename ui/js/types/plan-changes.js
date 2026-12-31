// Compare the two real sources. A moved or requested deletion should not
// distract from a missing condition. Suggestions refer to the current source.
import { lineDiff } from "../diff.js";

// Pair a rewritten line with its own original even if another line beside it
// vanished. The diff still displays the literal text from each version.
export function planRows(before, after, edits = []) {
  const prior = before.split(/\r\n?|\n/);
  const next = after.split(/\r\n?|\n/);
  const aligned = [...prior];
  const starts = lines(before);
  const present = new Set(next);
  const rewrites = new Map();
  let i = 0;
  for (const edit of [...edits].sort((a, b) => a.start - b.start)) {
    if (!edit.replacement || /[\r\n]/.test(edit.quote + edit.replacement)) continue;
    while (starts[i + 1] <= edit.start) i++;
    if (!rewrites.has(i)) rewrites.set(i, []);
    rewrites.get(i).push(edit);
  }
  for (const [i, changes] of rewrites) {
    if (present.has(prior[i])) continue;
    let value = prior[i];
    for (const edit of changes.reverse()) {
      value = value.slice(0, edit.start - starts[i]) + edit.replacement + value.slice(edit.end - starts[i]);
    }
    if (present.has(value)) aligned[i] = value;
  }
  // lineDiff drops a terminal LF. Preserve the final blank line in this view.
  const rows = lineDiff(aligned.join("\n") + "\n", next.join("\n") + "\n");
  for (const row of rows) {
    if (!row.left) continue;
    row.left.text = prior[row.left.n - 1];
    if (row.type === "same" && row.left.text !== row.right.text) row.type = "mod";
  }
  return rows;
}

function lines(text) {
  const starts = [0];
  for (const m of text.matchAll(/\r\n?|\n/g)) starts.push(m.index + m[0].length);
  return starts;
}
const prose = s => s.trim().replace(/^(?:[-*+]|\d+[.)])\s+/, "").replace(/\s+/g, " ");

// One contiguous gap can be restored by a single reversible replacement,
// anchored to the next surviving line or, at the end, the preceding one.
export function missingLines(base, text, rows = planRows(base.text, text, base.edits)) {
  const from = lines(base.text), to = lines(text);
  // Match a moved line only against an unused copy. A rule still present
  // under "Owners" must not hide a loss under "Guests".
  const unmatched = new Map();
  for (const { left, right } of rows) {
    if (!right) continue;
    const value = prose(right.text);
    if (value && value !== prose(left?.text || ""))
      unmatched.set(value, (unmatched.get(value) || 0) + 1);
  }
  const newline = text.match(/\r\n?|\n/)?.[0] || base.text.match(/\r\n?|\n/)?.[0] || "\n";
  // A comment or a word edit is not consent to remove the whole line.
  const deletions = base.edits.filter(edit => edit.replacement === "").sort((a, b) => a.start - b.start);
  let index = 0;
  const missing = rows.map(row => {
    if (row.type !== "del" || !prose(row.left.text)) return false;
    const start = from[row.left.n - 1], end = start + row.left.text.length;
    while (deletions[index]?.end <= start) index++;
    const edit = deletions[index];
    if (edit && edit.start < end) {
      const retained = base.text.slice(start, Math.max(start, edit.start)) + base.text.slice(Math.min(edit.end, end), end);
      if (!prose(retained) || /^\s*(?:[-*+]|\d+[.)])\s*$/.test(retained)) return false;
    }
    const value = prose(row.left.text), copies = unmatched.get(value) || 0;
    if (!copies) return true;
    unmatched.set(value, copies - 1);
    return false;
  });
  const items = [];
  for (let i = 0; i < rows.length; i++) {
    if (!missing[i]) continue;
    const first = i;
    const removed = [rows[i].left.text];
    while (missing[i + 1]) removed.push(rows[++i].left.text);
    const line = removed.join(newline);
    const item = { number: rows[first].left.n, line };
    const next = rows[i + 1]?.right, previous = rows[first - 1]?.right;
    const ahead = Boolean(next?.text.trim());
    const anchor = ahead ? next : previous;
    if (anchor?.text.trim() && text.length + line.length + newline.length <= 64000) {
      const start = to[anchor.n - 1], quote = anchor.text;
      const replacement = ahead ? line + newline + quote : quote + newline + line;
      item.restore = { start, end: start + quote.length, quote, replacement };
    }
    items.push(item);
  }
  return items;
}

// Highlight changed words as units, including a common digit in “60 → 80”.
// Unicode mode keeps complete code points together.
export function wordChange(before, after) {
  const parts = s => s.match(/[\p{Letter}\p{Number}\p{Mark}_]+|\s+|./gu) || [];
  const left = parts(before), right = parts(after);
  let p = 0, s = 0;
  while (p < left.length && p < right.length && left[p] === right[p]) p++;
  while (s < left.length - p && s < right.length - p && left.at(-s-1) === right.at(-s-1)) s++;
  return {
    prefix: left.slice(0, p).join(""), suffix: left.slice(left.length - s).join(""),
    removed: left.slice(p, left.length - s).join(""), added: right.slice(p, right.length - s).join(""),
  };
}

// The author binds the example to a literal phrase. Do not guess which of
// two limits to preview, or accept a substring of a different number.
export function limitRange(text, example) {
  const { anchor, limit } = example;
  if (typeof anchor !== "string" || !anchor.trim()) return null;
  const start = text.indexOf(anchor);
  if (start < 0 || text.lastIndexOf(anchor) !== start) return null;
  const quote = String(limit);
  const hits = [...text.matchAll(/-?\d+(?:[.,]\d+)?/g)].filter(m =>
    m[0] === quote && m.index >= start && m.index + quote.length <= start + anchor.length);
  if (hits.length !== 1) return null;
  return { start: hits[0].index, end: hits[0].index + quote.length, quote };
}

// Apply only a literal numeric substitution. A rewritten rule, a new unit
// or a deletion needs a fresh example from the agent.
export function proposedLimit(range, edits) {
  const changed = edits.filter(e => e?.replacement != null && e.end > range.start && e.start < range.end);
  if (!changed.length) return Number(range.quote);
  if (changed.length !== 1) return null;
  const edit = changed[0];
  const prefix = edit.quote.slice(0, Math.max(0, range.start - edit.start));
  const suffix = edit.quote.slice(Math.max(0, range.end - edit.start));
  if (!edit.replacement.startsWith(prefix) || !edit.replacement.endsWith(suffix)) return null;
  const digits = edit.replacement.slice(prefix.length, edit.replacement.length - suffix.length);
  const value = range.quote.slice(0, Math.max(0, edit.start - range.start)) + digits
    + range.quote.slice(edit.end - range.start);
  const number = Number(value);
  return String(number) === value && Number.isSafeInteger(number) ? number : null;
}
