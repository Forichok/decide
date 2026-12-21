// The same closed set of fields drives the four MCP schemas and the reader.
// Provider-specific data goes in fields, never in a raw response from the tracker.
import { arrayOf, number, object, oneOf, shared, string, union } from "./registry/shared.mjs";
import { safeLink, secret } from "../ui/js/issues/links.js";
import { unknownFields } from "./registry/strict.mjs";

const strict = (def) => ({ ...def, nullable: false });
const text = strict(string("Text."));
const count = strict(number("A nonnegative number."));
const image = strict(string("Inline PNG, JPEG, GIF or WebP."));
const url = strict(string("HTTP(S) link without credentials."));
const id = strict(string("Local issue ID."));
const strings = strict(shared("texts", arrayOf(text, "List of strings.")));
const entry = (doc, fields, ...required) => strict(object(doc, fields, required.length ? { required } : {}));
const rows = (doc, fields, ...required) => strict(arrayOf(entry(doc, fields, ...required), doc));
const person = strict(shared("person", union("Name or person.", text, entry("Person.", { name: text, avatar: image }, "name"))));
const issue = entry("Tracker issue.", {
  id, tracker: text, icon: image, key: id, url, title: text, project: text, type: text, status: text,
  statusGroup: strict(oneOf(["todo", "active", "blocked", "review", "done", "cancelled"], "Optional status colour.")),
  priority: text, assignee: person, author: person, description: text,
  criteria: strings, labels: strings, components: strings, sprint: text, epic: text, release: text, milestone: text,
  points: count, estimate: text, spent: text, created: text, updated: text, due: text,
  progress: entry("Progress.", { done: count, total: count }, "done", "total"),
  relations: rows("Related issues.", { kind: text, ref: id, key: text, title: text, url }, "kind"),
  comments: rows("Tracker comments.", { author: person, date: text, text }, "text"),
  attachments: rows("Attachments.", { name: text, url, image }, "name"),
  changes: rows("Pull or merge requests.", { label: text, url }, "label", "url"),
  fields: rows("Custom fields.", { label: text, value: text }, "label", "value"),
  agent: entry("Agent's assessment.", {
    summary: text, reason: text, recommendation: text, rationale: text,
    risks: strings, dependencies: strings, duplicates: strings, context: text,
  }),
});
export const ISSUES = arrayOf(issue, "Tracker issues. Local id defaults to key.");
export const ISSUE_REFS = arrayOf(id, "Local IDs from issues. Use one string or a list.", { orOne: true });

// Check the bytes too. Declaring SVG or HTML as a PNG doesn't make it a raster image.
function inlineImage(value) {
  const match = /^data:image\/(png|jpeg|gif|webp);base64,([A-Za-z0-9+/]+={0,2})$/i.exec(value);
  if (!match) return false;
  const bytes = Buffer.from(match[2], "base64");
  if (bytes.toString("base64") !== match[2]) return false;
  switch (match[1].toLowerCase()) {
    case "png": return bytes.toString("hex", 0, 8) === "89504e470d0a1a0a";
    case "jpeg": return bytes.toString("hex", 0, 3) === "ffd8ff";
    case "gif": return /^GIF8[79]a$/.test(bytes.toString("latin1", 0, 6));
    case "webp": return bytes.toString("latin1", 0, 4) === "RIFF" && bytes.toString("latin1", 8, 12) === "WEBP";
  }
}

const validId = (v) => typeof v === "string" && v.trim() && !/[\x00-\x1f\x7f]/.test(v);
function read(value, def, where, add) {
  const bad = (message) => { add("error", where, message); };
  if (def === person) return read(typeof value === "string" ? { name: value } : value, def.of[1], where, add);
  if (def.type === "array") {
    if (!Array.isArray(value)) return bad("expected a list");
    return value.map((v, i) => read(v, def.items, where + "[" + i + "]", add)).filter((v) => v !== undefined);
  }
  if (def.type === "object") {
    if (!value || typeof value !== "object" || Array.isArray(value)) return bad("expected an object");
    unknownFields(value, Object.keys(def.fields), where, add);
    const out = {};
    for (const [key, field] of Object.entries(def.fields)) {
      if (!Object.hasOwn(value, key)) {
        if (def.required?.includes(key)) bad("missing " + key);
        continue;
      }
      const result = read(value[key], field, where + "." + key, add);
      if (result !== undefined) out[key] = result;
    }
    return out;
  }
  if (def.type === "number") return Number.isFinite(value) && value >= 0 ? value : bad("expected a nonnegative number");
  if (def.type === "enum") return def.values.includes(value) ? value : bad("use " + def.values.join(", "));
  if (typeof value !== "string" || !value.trim()) return bad("expected nonempty text");
  const s = value.trim();
  if (def === id && !validId(s)) return bad("expected a single-line issue ID");
  if (def === image) return inlineImage(s) ? s : bad("use an inline PNG, JPEG, GIF or WebP data URL");
  if (def === url) return safeLink(s) ? s : bad("use an HTTP(S) URL without credentials");
  for (const [link] of s.matchAll(/https?:\/\/[^\s<>"']+/gi)) {
    if (!safeLink(link)) return bad("remove unsafe links and credentials");
  }
  return s;
}

export function normalizeIssues(raw, { add }) {
  const ids = new Set();
  const out = [];
  if (!Array.isArray(raw)) {
    add("error", "issues", "expected a list of tracker issues");
    return out;
  }
  raw.forEach((value, i) => {
    const path = `issues[${i}]`;
    let valid = true;
    const reject = (level, where, message) => { valid = false; add(level, where, message); };
    const item = read(value, issue, path, reject);
    if (!item) return;
    item.id ??= item.key;
    if (!item.id) reject("error", path, "provide a local id or a key");
    else if (ids.has(item.id)) reject("error", path, "duplicate issue id, assign distinct local ids when keys repeat");
    ids.add(item.id);
    if (item.progress?.done > item.progress?.total) reject("error", path + ".progress", "done exceeds total");
    item.relations?.forEach((r, j) => {
      if (!r.ref && !r.key && !r.title && !r.url) reject("error", `${path}.relations[${j}]`, "provide a ref, key, title or url");
    });
    item.fields?.forEach((f, j) => {
      if (f.label && secret(f.label)) reject("error", `${path}.fields[${j}]`, "remove credentials from tracker fields");
    });
    if (valid) out.push(item);
  });
  return out;
}

export function normalizeIssueRefs(value, where, add) {
  const ids = new Set();
  for (const ref of Array.isArray(value) ? value : value == null ? [] : [value]) {
    if (validId(ref)) ids.add(ref.trim());
    else add("error", where, "expected a local issue ID or list of IDs");
  }
  return [...ids];
}

export function issueRefsOf(raw, path, add) {
  return raw.issueRefs == null ? {} : { issueRefs: normalizeIssueRefs(raw.issueRefs, path ? path + ".issueRefs" : "issueRefs", add) };
}

export function issueFieldsOf(raw, add) {
  return { ...(raw.issues != null && { issues: normalizeIssues(raw.issues, { add }) }), ...issueRefsOf(raw, "", add) };
}

// Visit only slots that display cards. Glossary terms and arbitrary metric names may include "issueRefs".
export function validateIssueRefs(spec, add) {
  const issues = spec.issues ?? [];
  const ids = new Set(issues.map((v) => v.id));
  const referenced = new Set();
  const check = (ref, path) => {
    if (!ids.has(ref)) add("error", path, `unknown issue ID ${/^https?:/i.test(ref) ? "(URL)" : JSON.stringify(ref.slice(0, 100))}, declare it in issues`);
  };
  issues.forEach((v, i) => v.relations?.forEach((r, j) => {
    if (r.ref) check(r.ref, `issues[${i}].relations[${j}].ref`);
  }));
  function visit(node, path) {
    if (node?.issueRefs == null) return;
    const where = path ? path + ".issueRefs" : "issueRefs";
    for (const ref of normalizeIssueRefs(node.issueRefs, where, add)) {
      check(ref, where);
      referenced.add(ref);
    }
  }
  const list = (v) => Array.isArray(v) ? v : v == null ? [] : [v];
  visit(spec, "");
  for (const name of ["questions", "cards", "brief", "chapters", "tasks"]) {
    list(spec[name]).forEach((node, i) => {
      const path = `${name}[${i}]`;
      visit(node, path);
      list(node?.options).forEach((option, j) => visit(option, `${path}.options[${j}]`));
      visit(node?.left, path + ".left");
      visit(node?.right, path + ".right");
    });
  }
  return referenced;
}
