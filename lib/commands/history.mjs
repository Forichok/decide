// history — the decisions already made in this project, so nothing is asked twice.

import { deferredDecisions, formatDeferred, formatJournal, formatOverlaps, overlaps, readJournal } from "../journal.mjs";
import { formatSettings } from "../settings.mjs";
import { STAGES, taskDigest } from "../task-flow.mjs";
import { PROJECT, UserError } from "./shared.mjs";

export default {
  name: "history",
  summary: "decisions already made in this project",
  description: "Decisions already made in this project (newest first), to avoid asking the same thing twice.",
  mcp: true,
  cli: true,
  legacyFlag: "--journal",
  params: {
    project: PROJECT,
    limit: { kind: "number", schema: { type: "number", description: "Default 10." } },
    query: { kind: "string", schema: { type: "string", description: "Filter by text." } },
    status: { kind: "string", schema: { type: "string", enum: ["all", "live", "superseded"], description: "live: only decisions that still hold. Default all." } },
    topic: { kind: "string", schema: { type: "string", description: "A question you are about to ask: lists the live decisions on the same topic." } },
    task: { kind: "string", schema: { type: "string", description: "Exact name for active decisions and outcome IDs." } },
    stage: { kind: "string", schema: { type: "string", enum: STAGES, description: "With task, suggest a tool." } },
  },
  run(args, ctx) {
    const task = String(args.task || "").trim();
    if (args.stage && (!task || !STAGES.includes(args.stage) || args.topic || args.query || (args.status && args.status !== "live")))
      throw new UserError("Use stage with a task and its active decisions. Choose " + STAGES.join(", ") + ".");
    if (task && !args.query && !args.topic && (!args.status || args.status === "live")) {
      return { text: taskDigest(ctx.project, task, Math.max(1, Number(args.limit) || 12), args.stage) };
    }
    if (args.topic) {
      const hits = overlaps(ctx.project, [String(args.topic)], { task, limit: Number(args.limit) || 10 });
      return { text: hits.length ? formatOverlaps(hits) : `No live decision in this project looks like «${args.topic}».` };
    }
    const status = ["all", "live", "superseded"].includes(args.status) ? args.status : task ? "live" : "all";
    const journal = formatJournal(readJournal(ctx.project, { task, limit: Number(args.limit) || 10, query: args.query || "", status }));
    // Deferred decisions come first, in a block of their own: they are the open ends.
    const deferred = status === "superseded" ? "" : formatDeferred(deferredDecisions(ctx.project, { task }));
    return { text: [formatSettings(ctx.project.dataDir), deferred, journal].filter(Boolean).join("\n\n") };
  },
};
