// Optional accessibility data supplied by the screenshot producer. No DOM,
// selector, field value or URL is needed to explain a point on a capture.
const fail = (message, status = 422) => { throw Object.assign(new Error(message), { status }); };
const validKeys = (row, keys) => row && typeof row === "object" && !Array.isArray(row) && Object.keys(row).every(key => keys.includes(key));
const label = (v, max) => typeof v === "string" && v.trim() && v.length <= max && !/[\u0000-\u001f\u007f]|https?:\/\//i.test(v);

export function elementHints(rows) {
  if (!Array.isArray(rows) || rows.length > 200) fail("Use up to 200 element hints for a screenshot.");
  return rows.map(row => {
    if (!validKeys(row, ["name", "role", "x", "y", "w", "h"])) fail("An element allows a static name, role and box only.");
    const { name, role, x, y, w, h } = row;
    if (!label(name, 100) || !label(role, 40) || !/^[a-z][a-z0-9-]*$/i.test(role) ||
        ![x,y,w,h].every(Number.isFinite) || x < 0 || y < 0 || w <= 0 || h <= 0 || x + w > 1 || y + h > 1)
      fail("An element needs a short static name, role and a normalized box inside the image.");
    return { name: name.trim(), role, x, y, w, h };
  });
}

// Never infer which control the user meant when boxes overlap. A region
// covering several controls keeps its geometry without a guessed label.
export function atPoint(elements, mark) {
  const hits = elements?.filter(e => mark.x >= e.x && mark.y >= e.y &&
    mark.x + (mark.w || 0) <= e.x + e.w && mark.y + (mark.h || 0) <= e.y + e.h);
  if (hits?.length === 1) return hits[0];
}

function sampleOf(row) {
  if (validKeys(row, ["unit"]) && row.unit === "empty") return { unit: "empty" };
  if (!validKeys(row, ["unit", "count"]) || !["characters", "words"].includes(row.unit) ||
      !Number.isSafeInteger(row.count) || row.count < 1 || row.count > 10000)
    fail("Use an empty synthetic sample or 1–10000 words or characters.");
  return { unit: row.unit, count: row.count };
}

export const sampleName = s => s.unit === "empty" ? "empty field" : s.count + " " + (s.count === 1 ? s.unit.slice(0, -1) : s.unit);

export function requestFor(rec, body) {
  if (!validKeys(body, ["op", "ref", "sample"])) fail("A synthetic sample cannot contain original text.");
  const mark = rec.state.visual.marks.find(m => m.id === body.ref);
  if (!mark) fail("Unknown remark.", 409);
  if (mark.recheck && !mark.recheck.result) fail("A recheck of this remark is already pending.", 409);
  const sample = sampleOf(body.sample);
  const build = rec.spec.range.head;
  const { id: ref, task, evidence, side, viewport, element, time, x, y, w, h } = mark;
  const anchor = time != null ? { time } : { x, y, ...(w != null && { w, h }) };
  const recheck = { ref, build, sample, evidence, side, viewport, ...anchor, ...(element && { element }) };
  return { qid: task, text: mark.text, title: rec.spec.tasks.find(t => t.id === task).title, recheck };
}

export function checkedReport(raw, build) {
  if (!validKeys(raw, ["build", "check", "verdict"]) || !["pass", "fail", "inconclusive"].includes(raw.verdict) || !label(raw.check, 250))
    fail("Use recheck with build, check and verdict (pass, fail or inconclusive).");
  if (!build || raw.build !== build) fail("Use this exact build. A later build needs a new visual round.", 409);
  return { build, check: raw.check.trim(), verdict: raw.verdict };
}

export function recordRequest(visual, e) {
  return { ...visual, marks: visual.marks.map(m => m.id !== e.recheck.ref ? m : {
    ...m, recheck: { askId: e.id, sample: e.recheck.sample, build: e.recheck.build, confirmed: false },
  }) };
}

export function recordReport(visual, e) {
  return { ...visual, marks: visual.marks.map(m => m.recheck?.askId !== e.id ? m : {
    ...m, recheck: { ...m.recheck, confirmed: false, result: { ...e.recheck, detail: e.text } },
  }) };
}

export function reportLine(mark) {
  const { element, viewport, recheck } = mark;
  const context = element && [element.role, element.name, viewport].join(" · ");
  if (!recheck) return context || "";
  const { sample, result, confirmed, build } = recheck;
  return [context, "Synthetic " + sampleName(sample), "build " + build, result ? [result.check, result.verdict, result.detail,
    confirmed ? "confirmed by owner" : "not confirmed by owner"].join(" · ") : "recheck pending"].filter(Boolean).join(" · ");
}
