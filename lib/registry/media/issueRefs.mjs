import { ISSUE_REFS, issueRefsOf } from "../../issues.mjs";

export default {
  name: "issueRefs",
  summary: "For tracker data, use spec.issues by default. Reference local IDs here (id defaults to key). For reading without votes pass {browse:true, issues} and omit questions.",
  deckSummary: "Use tracker cards by default. Put issues in spec once (id defaults to key). Reference IDs on cards, sides and brief entries.",
  field: ISSUE_REFS,
  normalize(out, { raw, path, add }) {
    Object.assign(out, issueRefsOf(raw, path, add));
  },
  lint() {},
  round: { issues: [{ key: "JD-1", title: "Retry" }] },
  example: { issueRefs: "JD-1" },
};
