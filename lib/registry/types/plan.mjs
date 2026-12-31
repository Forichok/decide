// The public spec names the earlier round. Only the server can supply its text and edits.
import { limitRange } from "../../../ui/js/types/plan-changes.js";
import { arrayOf, number, object, oneOf, string } from "../shared.mjs";
import { unknownInside } from "../strict.mjs";

const statuses = ["addressed", "deferred", "open"];
const field = object("The Markdown source and optional follow-up.", {
  text: string("Original Markdown, up to 64000 UTF-16 code units.", { nullable: false }),
  previous: string("Earlier round ID for this plan question in the same project."),
  replies: arrayOf(object("How the agent handled one edit.", {
    id: string("The exact edit ID returned by wait."),
    status: oneOf(statuses, "The agent's assessment."),
    detail: string("What changed or why the issue is still open."),
  }, { required: ["id", "status", "detail"] }), "One reply per previous edit. Missing replies stay open."),
  example: object("Optional illustration of an inclusive numeric limit.", {
    label: string("What the number measures."),
    anchor: string("Unique passage containing the limit to preview edits."),
    limit: number("Largest allowed whole number."),
    unit: string("Unit next to the number."),
    allowed: string("Predicted outcome at or below the limit."),
    above: string("Predicted outcome above the limit."),
  }, { required: ["label", "limit", "unit", "allowed", "above"] }),
}, { required: ["text"], brief: "Markdown text, optional previous round ID, replies and example" });

const record = v => v && typeof v === "object" && !Array.isArray(v);
const words = v => typeof v === "string" && v.trim().length > 0;

export default {
  name: "plan",
  summary: "Review plan.text as Markdown. The owner approves it or requests edits to exact passages. Set plan.previous to the prior round ID and reply by edit ID.",
  fields: { plan: field },
  normalize(q, { raw, where, add }) {
    const p = raw.plan;
    const at = `${where}.plan`;
    q.mine = true;
    q.plan = { text: "" };
    if (!record(p)) return add("error", at, "a plan needs an object with Markdown text");
    unknownInside(p, field, at, add);
    if (!words(p.text) || p.text.length > 64000) add("error", `${at}.text`, "give non-empty Markdown up to 64000 characters");
    else q.plan.text = p.text; // Whitespace, including CRLF, belongs to the source offsets.
    if ("previous" in p) {
      if (typeof p.previous !== "string" || !/^[0-9a-z]+-[0-9a-f]{6}$/.test(p.previous)) add("error", `${at}.previous`, "use a round ID such as 1-abcdef");
      else q.plan.previous = p.previous;
    }
    if ("replies" in p) {
      if (!q.plan.previous || !Array.isArray(p.replies)) add("error", `${at}.replies`, "replies need a previous round and an array");
      else {
        const ids = new Set();
        q.plan.replies = [];
        p.replies.forEach((r, i) => {
          if (!record(r) || !words(r.id) || ids.has(r.id) || !statuses.includes(r.status) || !words(r.detail)) {
            return add("error", `${at}.replies[${i}]`, "give a unique edit ID, status (addressed, deferred or open) and an explanation");
          }
          ids.add(r.id);
          q.plan.replies.push({ id: r.id, status: r.status, detail: r.detail });
        });
      }
    }
    if ("example" in p) {
      const ex = p.example;
      if (!record(ex) || !Number.isSafeInteger(ex.limit) || !["label", "unit", "allowed", "above"].every(k => words(ex[k]))) {
        add("error", `${at}.example`, "give label, unit, integer limit and outcomes allowed and above");
      } else {
        const { label, unit, limit, allowed, above } = ex;
        q.plan.example = { label, unit, limit, allowed, above };
        if ("anchor" in ex) {
          if (limitRange(q.plan.text, ex)) q.plan.example.anchor = ex.anchor;
          else add("error", at + ".example.anchor", "quote one unique passage containing the exact limit once");
        }
      }
    }
  },
  lint(q, add) {
    if (q.options.length) add("error", "a plan takes edits directly. Omit options");
  },
  seconds: q => 30 + Math.ceil(q.plan.text.length / 20),
  example: {
    id: "upload", type: "plan", title: "How should uploads work?",
    plan: { text: "## Attachments\n- Accept files up to 10 MB.\n- Keep the draft if an upload fails." },
  },
};
