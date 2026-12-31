// explain — answer the user's question about one question of an open round: text and visuals under it.
// The media are sent as they were given, with the project's working tree as the base of relative paths;
// the server reads every kind and spelling through the media registry, as it does for a question.

import { api } from "../client.mjs";
import { MEDIA_FIELDS } from "../registry/index.mjs";
import { ISSUE_REF_SCHEMA, PROJECT, ROUND, UserError, readJsonFile, unknownRound } from "./shared.mjs";

const LISTED = {
  images: { kind: "list", schema: { type: "array", items: { type: "string" }, description: "Image paths (absolute or relative to project) or URLs." } },
  mermaid: { kind: "string", schema: { type: "string", description: "Mermaid diagram source." } },
  code: { kind: "string", schema: { type: "string", description: "Code or diff to show." } },
  compare: { kind: "json", schema: { type: "object", description: "Before/after slider: {before: image, after: image, labels?: [before, after]}.", additionalProperties: true } },
  video: { kind: "any", schema: { description: "A short clip: path or URL of an mp4, webm or gif, or {src, caption}." } },
  diff: { kind: "json", schema: { type: "object", description: "Side-by-side text diff: {before: text, after: text, lang?, labels?}.", additionalProperties: true } },
  table: { kind: "json", schema: { type: "object", description: "Data table: {columns: [...], rows: [[...]], caption?}.", additionalProperties: true } },
  chart: { kind: "json", schema: { type: "object", description: "Simple chart: {type: \"bar\"|\"line\", labels: [...], series: [{name, values}], unit?, title?}.", additionalProperties: true } },
};
// Every other kind and spelling a question takes (html, preview, image, link, links, videos, …): accepted as it
// is, and not listed to the agent, whose tool says what 2.1's did.
const MORE = Object.fromEntries(Object.keys(MEDIA_FIELDS).filter((name) => name !== "issueRefs" && !(name in LISTED)).map((name) => [name, { kind: "any" }]));

export default {
  name: "explain",
  summary: "answer the user's question about a question of an open round",
  description: "Reply under an item, or omit question for the round dialog. Use askId to answer a message; omit it to write first. Accepts markdown, all media and a two-button choice.",
  mcp: true,
  cli: true,
  legacyFlag: "--reply",
  legacyValue: "round",
  required: ["round", "text"],
  params: {
    project: PROJECT,
    round: ROUND(),
    question: { kind: "string", schema: { type: "string", description: "Question id the explanation belongs to." } },
    askId: { kind: "string", schema: { type: "string", description: "Id of the user's ask, if wait returned one." } },
    text: { kind: "string", schema: { type: "string", description: "Short, plain explanation. Markdown: lists, tables, > quotes, ### headings." } },
    ...LISTED,
    ...MORE,
    // 3.0: a change to the round that goes with the reply ({ops, reason, override?, keepAnswers?}, as the patch tool).
    patch: { kind: "json", schema: { type: "object", description: "A patch to send with this reply, e.g. {ops:[{upsertIssues:[{id,description}]}]}.", additionalProperties: true } },
    choice: { kind: "json", schema: { type: "object", required: ["text", "options"], properties: { text: { type: "string" }, options: { type: "array", items: { type: "string" }, minItems: 2, maxItems: 2 } }, additionalProperties: false } },
    issueRefs: { kind: "list", schema: { ...ISSUE_REF_SCHEMA, description: "Show issue cards by local ID." } },
    recheck: { kind: "json", schema: { type: "object", description: "For an explicit visual recheck. Supply askId and the exact build.", required: ["build","check","verdict"], additionalProperties: false,
      properties: { build: { type: "string" }, check: { type: "string" }, verdict: { enum: ["pass","fail","inconclusive"] } } } },
    file: { kind: "path", positional: 1, only: "cli" },
  },
  async run(args, ctx) {
    const { round, project: _project, file, ...given } = args;
    // A reply.json is the same fields; what is passed beside it wins.
    const body = file ? { ...readJsonFile(file), ...given } : given;
    if (!round) throw new UserError("Pass round.");
    if (args.project) void ctx.project;
    const server = await ctx.server();
    const res = await api(server, `/api/rounds/${encodeURIComponent(round)}/explain`, {
      method: "POST",
      body: { ...body, text: body.text || "", ...(ctx.hasProject && { base: ctx.project.top }) },
      timeoutMs: 5000,
    }).catch((e) => {
      throw e.status === 404 ? unknownRound(round) : e;
    });
    if (ctx.cli) return { text: [...(res.warnings || []).map((w) => `decide: warn ${w}`), body.question ? `decide: explanation posted to question ${body.question}` : "decide: reply posted to the round dialog"].join("\n") };
    const warn = res.warnings?.length ? `\nWarnings: ${res.warnings.join("; ")}` : "";
    return { text: `${body.question ? `Explanation shown under question ${body.question}.` : "Reply shown in the round dialog."}${warn}\nCall wait again for the user's answers.` };
  },
};
