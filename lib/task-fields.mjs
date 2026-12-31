// A task is an exact, project-local key. A round title is free to change between stages.
// Cross-check references against the local journal only when opening a live round.
import { unknownFields } from "./registry/strict.mjs";
export { outcomeEvidence } from "../ui/js/outcome-evidence.js";

const plain = v => v && typeof v === "object" && !Array.isArray(v);
const text = v => typeof v === "string" ? v.trim() : "";

export const decisionId = value => typeof value === "string" && value.length <= 500 && /^[\da-z]+-[\da-f]{6}\/[^\u0000-\u001f\u007f]+$/i.test(value);

export function taskFields(raw, add, targets) {
  const out = {};
  const error = (path, message) => add("error", path, message);
  if (raw.blockedStep != null) {
    const step = text(raw.blockedStep);
    if (!step || step.length > 140 || /[\u0000-\u001f\u007f]/.test(step)) error("blockedStep", "name the blocked step in 1–140 characters");
    else out.blockedStep = step;
  }
  if (raw.task != null) {
    const task = text(raw.task);
    if (!task || task.length > 120 || /[\u0000-\u001f\u007f]/.test(task)) error("task", "provide a short, stable task name (1–120 characters)");
    else out.task = task;
  }
  function ref(value, path) {
    const id = text(value);
    if (!decisionId(id)) error(path, "use a decision ID from history, such as 1-123abc/where");
    return id;
  }
  function words(value, path) {
    const line = text(value);
    if (!line || line.length > 700) error(path, "use 1–700 characters");
    return line;
  }
  if (raw.outcomes != null) {
    if (!out.task) error("outcomes", "name the task these decisions belong to");
    if (!targets || !Array.isArray(raw.outcomes) || raw.outcomes.length > 100) error("outcomes", "use a list of up to 100 results in Review or Visual");
    else {
      const known = new Set(targets.map(item=>item.id));
      const seen = new Set();
      out.outcomes = raw.outcomes.flatMap((item,i) => {
        const path = "outcomes[" + i + "]";
        if (!plain(item)) { error(path,"provide a decision and its result"); return []; }
        unknownFields(item,["decision","target","result","check","status","at","version"],path,add);
        const decision = ref(item.decision,path+".decision");
        if (seen.has(decision)) error(path, "a decision can only appear once");
        seen.add(decision);
        const row = { decision, result: words(item.result,path+".result") };
        if (item.check != null) row.check = words(item.check,path+".check");
        if (item.status != null) {
          if (!["met","changed","open"].includes(item.status)) error(path+".status","use met, changed or open");
          else row.status = item.status;
        }
        if (item.target != null) {
          if (!known.has(item.target)) error(path+".target","name an existing chapter or visual task");
          else row.target = item.target;
        }
        if (item.version != null) row.version = words(item.version, path + ".version");
        if (item.at != null) {
          const focus = targets.find(t => t.id === row.target)?.focus || [];
          if (!focus.some(f => f.at === item.at)) error(path + ".at", "use a focus.at in the target chapter");
          else row.at = item.at;
        }
        return [row];
      });
    }
  }
  return out;
}
