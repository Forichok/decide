export function outcomeEvidence(spec, { snapshot, newer, visual } = {}) {
  const version = snapshot?.head || spec.range?.head;
  const openChecks = new Set();
  if (visual) {
    for (const mark of visual.marks || []) {
      if (mark.recheck && !mark.recheck.confirmed) openChecks.add(mark.task);
    }
    for (const reply of spec.replies || []) {
      if (visual.resolutions?.[reply.ref] !== "fixed") openChecks.add(reply.task);
    }
  }
  return (spec.outcomes || []).map(raw => {
    const row = { ...raw };
    if (row.at) row.place = spec.chapters?.find(c => c.id === row.target)?.focus?.findIndex(f => f.at === row.at);
    if (newer || snapshot?.workingTree?.expandedFrom || (row.version && row.version !== version)) row.gap = "version";
    else if (!row.version || !row.check || !row.target) row.gap = "unverified";
    else if (snapshot) {
      const checks = spec.checks?.filter(check => check.command === row.check) || [];
      if (checks.length === 1 && Number.isInteger(checks[0].exit)) row.exit = checks[0].exit;
      if (row.exit !== 0 || !(row.place >= 0)) row.gap = row.exit ? "failed" : "unverified";
    } else if (visual && (!visual.checks?.[row.target] || openChecks.has(row.target) ||
        ["reject", "later", "conditional"].includes(visual.taskDecisions?.[row.target]?.choice))) {
      row.gap = "unverified";
    }
    if (row.status === "met" && row.gap) row.status = "open";
    return row;
  });
}

export function previousResult(previous, outcome) {
  if (previous && (previous.result !== outcome.result || previous.status !== outcome.status)) return previous.result;
}
