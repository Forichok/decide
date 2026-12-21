// Display names belong to the tracker. Use the local id for navigation, never the key.
export const field = (issue, key) => (key === "assignee" ? issue.assignee?.name : issue[key]) ?? "";

// Summary rows follow the order of the decision, including ranked and
// bucketed options. A pairwise comparison reports its winner.
export function answerIssues(q, answer = {}) {
  if (!q?.options?.some(o => o?.issueRefs?.length)) return { issueRefs: [q?.issueRefs ?? []].flat() };
  const ids = answer.winner ? [answer.winner] : answer.order?.length ? answer.order :
    answer.buckets ? Object.values(answer.buckets).flat() : answer.selected ?? [];
  const options = new Map((q?.options ?? []).map(o => [o.id, o]));
  return { issueRefs: [...new Set([q, ...[ids].flat().map(id => options.get(id))].flatMap(o => o?.issueRefs ?? []))] };
}

const lower = text => text.normalize().toLowerCase();
const indexed = new WeakMap();

function searchText(value) {
  if (!value || typeof value !== "object") return String(value ?? "");
  return Object.entries(value)
    .filter(([k]) => !["icon", "image", "avatar"].includes(k))
    .map(([, v]) => searchText(v)).join(" ");
}

function increment(counts, key) {
  counts.set(key, (counts.get(key) || 0) + 1);
}

export function selectIssues(issues, { query = "", filters = {}, sort, group } = {}) {
  const match = lower(query.trim());
  const active = Object.entries(filters).filter(([, value]) => value);
  const counts = new Map(), groups = new Map();
  const rows = issues.filter(issue => {
    if (active.some(([k, value]) => field(issue, k) !== value)) return false;
    if (match) {
      if (!indexed.has(issue)) indexed.set(issue, lower(searchText(issue)));
      if (!indexed.get(issue).includes(match)) return false;
    }
    if (issue.status) increment(counts, issue.status);
    if (group) increment(groups, field(issue, group));
    return true;
  });
  if (group || sort) {
    const collator = new Intl.Collator(undefined, { numeric: true });
    const compare = (a, b, k) => {
      if (!k) return 0;
      const x = field(a, k), y = field(b, k);
      if (!x || !y) return Number(!x) - Number(!y);
      const byValue = collator.compare(x, y) * (k === "updated" ? -1 : 1);
      // Numeric collation can tie different group names, e.g. T2 and T02.
      if (!byValue && k === group && x !== y) return x < y ? -1 : 1;
      return byValue;
    };
    rows.sort((a, b) => compare(a, b, group) || compare(a, b, sort));
  }
  return { rows, counts, groups };
}

// Check the source again before setting src in a saved offline round.
export const inlineImage = src => /^data:image\/(png|jpeg|webp|gif);base64,[A-Za-z0-9+/]+={0,2}$/i.test(src);
