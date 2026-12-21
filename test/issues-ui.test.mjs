import test from "node:test";
import assert from "node:assert/strict";
import { selectIssues, inlineImage, answerIssues } from "../ui/js/issues/model.js";
import { safeLink } from "../ui/js/issues/links.js";

test("summaries include the associated issues in decision order, without duplicates", () => {
  const q = { issueRefs: ["root"], options: [{ id: "a", issueRefs: ["root", "A"] }, { id: "b", issueRefs: "B" }] };
  for (const a of [{ order: ["b", "a"] }, { buckets: { early: ["b"], late: ["a"] } }]) {
    assert.deepEqual(answerIssues(q, a).issueRefs, ["root", "B", "A"]);
  }
  assert.deepEqual(answerIssues(q, { winner: "b", order: ["b", "a"] }).issueRefs, ["root", "B"]);
  assert.deepEqual(answerIssues(q, { selected: ["a"] }).issueRefs, ["root", "A"]);
});

const catalogue = [
  { id: "one", tracker: "JD", key: "P-10", status: "Open", type: "Bug", title: "Retry",
    assignee: { name: "李", avatar: "unused" }, comments: [{ text: "Номер вызова", author: { name: "Maurício" } }],
    fields: [{ label: "Team", value: "Transport" }], priority: "P2" },
  { id: "two", tracker: "Trailby", key: "P-10", status: "Open", priority: "P1", description: "Cache", assignee: { name: "B" } },
  { id: "three", tracker: "JD", key: "P-2", title: "Send", status: "Blocked", assignee: { name: "A" } },
  { id: "four", title: "Reconnect" },
];
const ids = options => selectIssues(catalogue, options).rows.map(issue => issue.id);

test("search includes comments, people and custom fields but skips embedded images", () => {
  for (const query of [" НОМЕР вызова ", "maurício", "李", "Transport"]) assert.deepEqual(ids({ query }), ["one"]);
  assert.deepEqual(ids({ query: "unused" }), []);
  assert.deepEqual(ids({ query: "cache" }), ["two"]);
  assert.deepEqual(ids({ query: "p-10" }), ["one", "two"]);
});

test("filters intersect and statistics and group counts use only visible issues", () => {
  const filters = { status: "Open", tracker: "JD", assignee: "李", type: "Bug", priority: "P2" };
  assert.deepEqual(ids({ filters }), ["one"]);
  assert.deepEqual(ids({ filters: { ...filters, tracker: "Trailby" } }), []);
  const { counts, groups } = selectIssues(catalogue, { filters: { status: "Open" }, group: "assignee" });
  assert.deepEqual([...counts], [["Open", 2]]);
  assert.equal(groups.get("李"), 1);
  assert.equal(groups.get("B"), 1);
});

test("sort is stable within groups and leaves source order and missing values intact", () => {
  assert.deepEqual(ids({ sort: "key" }), ["three", "one", "two", "four"]);
  assert.deepEqual(ids({ group: "tracker", sort: "key" }), ["three", "one", "two", "four"]);
  assert.deepEqual(ids({ group: "status", sort: "priority" }), ["three", "two", "one", "four"]);
  assert.deepEqual(ids({}), ["one", "two", "three", "four"]);
});

test("group labels that sort alike still form separate, contiguous groups", () => {
  const issues = ["T2", "T02", "T2"].map((tracker, i) => ({ tracker, id: String(i) }));
  const { rows, groups } = selectIssues(issues, { group: "tracker" });
  assert.equal(groups.size, 2);
  assert.equal(rows.findIndex(i => i.id === "2") - rows.findIndex(i => i.id === "0"), 1);
});

test("tracker URLs are manual HTTP(S) links only and image sources must be inline raster data", () => {
  for (const url of ["https://tracker.test/a?x=1&pageToken=cursor", "http://localhost:9000"]) assert.equal(safeLink(url), true);
  for (const url of ["//tracker.test", "/r/foo", "javascript:void(0)", "https://name:pass@tracker.test", "https://tracker.test/a?access_token=secret", "https://t/?X-Amz-Signature=x", "https://t/#sig=x", "https://t/?AWSAccessKeyId=x", "https://"]) {
    assert.equal(safeLink(url), false, url);
  }
  for (const src of ["https://tracker.test/avatar", "data:image/svg+xml;base64,QQ==", "/r/no", "blob:x", null]) assert.equal(inlineImage(src), false);
  assert.equal(inlineImage("data:image/png;base64,iVBORw0KGgo="), true);
});
