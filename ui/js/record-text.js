// Keep the agent's machine-readable digest out of the owner's decision list.
// Heading and edit are stored together so duplicate limits remain distinguishable.
function* headings(source) {
  let fence;
  for (const row of source.matchAll(/[^\r\n]+/g)) {
    const line = row[0];
    const marker = /^ {0,3}(\x60{3,}|~{3,})/.exec(line)?.[1];
    if (marker) {
      if (!fence) fence = marker;
      else if (marker.startsWith(fence)) fence = null;
    }
    const match = !fence && /^ {0,3}(#{1,6})\s+(.+?)(?:\s+#+)?\s*$/.exec(line);
    if (match) yield { start: row.index, depth: match[1].length, title: match[2] };
  }
}

export function planHeading(source, offset) {
  let title = "";
  for (const heading of headings(source)) {
    if (heading.start >= offset) break;
    title = heading.title;
  }
  return title;
}

// A changed word can appear between identical neighboring lines under
// another heading. Use the complete heading path, even for nested sections.
export function planSection(source, offset) {
  const path = [], seen = new Map();
  let section = "";
  for (const { start, depth, title } of headings(source)) {
    path.length = depth;
    path[depth - 1] = title;
    const key = path.join("\n");
    seen.set(key, (seen.get(key) || 0) + 1);
    if (start <= offset) section = key;
  }
  return seen.get(section) > 1 ? null : section;
}

// A line inserted next to an unchanged anchor should read as one addition.
// The untouched anchor remains part of the exact range sent to the agent.
export function insertion({ quote, replacement }) {
  if (!replacement || !quote || /[\r\n]/.test(quote)) return null;
  const normal = replacement.replace(/\r\n?/g, "\n");
  if (normal.endsWith("\n" + quote)) return { side: "before", text: normal.slice(0, -quote.length - 1) };
  if (normal.startsWith(quote + "\n")) return { side: "after", text: normal.slice(quote.length + 1) };
  return null;
}

export function editText(edit, t) {
  const { quote, replacement, comment } = edit;
  const inserted = insertion(edit);
  if (inserted?.text.trim()) {
    const phrase = inserted.text.replace(/^[-*+] /gm, "");
    return [edit.heading, (t ? t("plan.insert") : "+") + " «" + phrase + "»", comment].filter(Boolean).join(" · ");
  }
  const change = replacement === "" ? (t ? t("plan.delete") : "−") + " «" + quote + "»"
    : "«" + quote + "»" + (replacement == null ? "" : " → «" + replacement + "»");
  return [edit.heading, change, comment].filter(Boolean).join(" · ");
}

export function recordText(row, t) {
  if (row.flag === "later") return [t("flow.later"), row.revisit].filter(Boolean).join(" · ");
  if (row.flag === "incomplete" || row.flag === "skip") return t("sum.skip");
  if (row.flag === "none") return t("sum.none");
  if (row.plan === "approve") return t("plan.approved");
  if (row.plan === "revise") return [t("plan.revise"), row.value].filter(Boolean).join(" · ");
  if (!row.value) return row.answer;
  return [row.value, row.condition && t("sum.condition", row.condition)].filter(Boolean).join(" · ");
}
