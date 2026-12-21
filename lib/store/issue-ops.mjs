import { normalizeIssueRefs, normalizeIssues, validateIssueRefs } from "../issues.mjs";

function check(level, path, message) {
  if (level !== "error") return;
  throw Object.assign(new Error(`${path}: ${message}`), { status: 400, issues: [{ level, path, message }] });
}

export function checkedCatalogue(spec) {
  const checked = spec.issues === undefined ? spec : { ...spec, issues: normalizeIssues(spec.issues, { add: check }) };
  validateIssueRefs(checked, check);
  return checked;
}

// Keep only the deltas in the log. The catalogue follows arrival order even for
// override patches, which otherwise run after the user's rules.
export function mergeIssues(issues, ops) {
  const byId = new Map((issues ?? []).map(item => [item.id, item]));
  for (const op of ops) {
    for (const item of op.upsertIssues ?? []) byId.set(item.id, { ...byId.get(item.id), ...item });
  }
  return [...byId.values()];
}

const list = value => Array.isArray(value) ? value : value == null ? [] : [value];

// Check all new references against the finished catalogue. An explanation and
// its patch may name an issue introduced by the last operation.
export function issueOps(issues, ops, reply) {
  const nodes = [];
  function node(value, path) {
    if (!value || typeof value !== "object" || Array.isArray(value) || value.issueRefs === undefined) return;
    value.issueRefs = normalizeIssueRefs(value.issueRefs, path + ".issueRefs", check);
    nodes.push({ issueRefs: value.issueRefs });
  }
  node(reply, "explain");
  if (!Array.isArray(ops)) return ops;
  let changed = false;
  const next = ops.map((op, i) => {
    if (!op || typeof op !== "object") return op;
    const path = `ops[${i}]`;
    if ("upsertIssues" in op) {
      if ("reason" in op && typeof op.reason !== "string") check("error", path + ".reason", "expected text");
      changed = true;
      const add = (level, at, message) => check(level, at.replace(/^issues/, path + ".upsertIssues"), message);
      return { ...op, upsertIssues: normalizeIssues(op.upsertIssues, { add }) };
    }
    const out = structuredClone(op);
    const item = out.set ?? out.add?.item ?? out.add?.question ?? out.add?.card;
    node(item, path);
    node(item?.left, path + ".left");
    node(item?.right, path + ".right");
    list(item?.options ?? out.addOptions?.options ?? out.setOptions?.options).forEach((value, j) => node(value, path + ".options[" + j + "]"));
    list(out.brief).forEach((value, j) => node(value, path + ".brief[" + j + "]"));
    return out;
  });
  if (changed || nodes.length) validateIssueRefs({ issues: changed ? mergeIssues(issues, next) : issues, questions: nodes }, check);
  return next;
}

export function answerRefs(card, side) {
  const refs = new Set([...list(card?.issueRefs), ...list(card?.[side]?.issueRefs)]);
  return refs.size ? { issueRefs: [...refs] } : {};
}
