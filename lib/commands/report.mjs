import { api } from "../client.mjs";
import { PROJECT, ROUND, UserError } from "./shared.mjs";

const line = description => ({ kind: "string", schema: { type: "string", description } });

export default {
  name: "report",
  summary: "show what happened after collecting the final brief",
  description: "After collecting the final brief, report what changed, the version and the check. This appears as an agent report, never as owner verification.",
  mcp: true,
  cli: true,
  required: ["round", "text"],
  params: {
    project: PROJECT,
    round: ROUND(),
    text: line("What changed or remains blocked, in one line."),
    version: line("Build, commit or artifact version."),
    check: line("What you tested and observed."),
  },
  async run({ round, text, version, check, project }, ctx) {
    if (!round || !text) throw new UserError("Pass round and text.");
    const body = { text, version, check, ...(project && { project: ctx.project.root }) };
    const server = await ctx.server({ patient: true });
    try {
      await api(server, "/api/rounds/" + encodeURIComponent(round) + "/report", { method: "POST", body });
    } catch (e) {
      if (e.status >= 400 && e.status < 500) throw new UserError(e.data?.error || e.message);
      throw e;
    }
    return { text: "Result recorded for round " + round + "." };
  },
};
