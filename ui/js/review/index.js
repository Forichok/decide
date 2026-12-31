// review/index.js — a code review on screen: the agent's overview, then the diff in chapters. On any
// line the reader leaves a comment (fix, nit: kept until the verdict) or asks the agent (sent at once,
// the answer comes back under the line). A chapter is marked read as a whole. One of three verdicts
// ends the round and carries every comment to the agent.
//
// The parts: overview.js (title, overview, rail, bar), chapters.js (cards and folded groups, loaded
// as they come near), hunk.js (one piece: lines, notes, the box). They share the state `s` made here.

import { workingScope } from "./working-scope.js";
import { liveTaskFlow, outdatedVerdictNotice } from "../task-flow.js";
import { h, $, iconEl, setLabel } from "../dom.js";
import { t } from "../i18n.js";
import { eyebrow } from "../header.js";
import { modalOpen, openModal, toast } from "../overlays.js";
import { play, slideSelection } from "../motion.js";
import { getRound, holdReload, onEvent, reviewAsk, reviewComment, reviewRead, reviewUncomment, submitRound } from "../net.js";
import { renderRoute } from "./route.js";
import { createChapters } from "./chapters.js";
import { trackCoverage, showFiles, coverageWarning } from "./coverage.js";
import { composer } from "./hunk.js";
import { checkState, renderBar, renderOverview, renderRail, renderTitle } from "./overview.js";

import { blockingFindings, decisionOf, findingsOf, openCounts, ownerOf, reviewerWarnings, saveFinding, sortedFindings } from "./reviewers.js";
import { markOf, paintResolutions, resolutionsOf, saveResolution } from "./resolved.js";
import { answerOf, decisionsOf, paintDecisions, saveDecision } from "./decisions.js";

const KEYS = [
  ["N", "cr.key.next"],
  ["J  K", "cr.key.step"],
  ["R", "cr.key.read"],
  ["↑  ↓", "cr.key.lines"],
  ["↵", "cr.key.comment"],
  ["⌘↵", "cr.key.verdict"],
  ["Esc", "cr.key.esc"],
];
const reduced = matchMedia("(prefers-reduced-motion: reduce)");

function arrive(el) {
  play(el, [{ opacity: .66, translate: "0 4px" }, { opacity: 1, translate: "0 0" }], { duration: 180 });
}

export function mountReview(round, env) {
  const s = {
    id: round.id,
    spec: round.spec,
    rv: round.review,
    dialog: round.dialog || [],
    listening: round.listening !== false,
    seq: round.seq || 0,
    loaded: new Map(), // piece id → {piece, el, group}: the pieces on screen
    draft: null, // the open box: {hunk, view?, line?, side?, kind, text, edit?}
    box: null, // its element
    note: "", // the words that go with the verdict
    current: "overview",
    sending: false,
    full: false, // the whole diff: nothing folded
  };

  const saving = new Map();
  const resolving = new Map();
  const answering = new Map();
  let outdated = Boolean(round.flow?.outdated?.length);
  let refreshVerdict;
  s.isAnswerSaving = (chapter, at) => answering.has(`${chapter}:${at}`);
  s.isResolutionSaving = (ref) => resolving.has(ref);
  const resolutionsByHunk = new Map();
  for (const row of resolutionsOf(s)) {
    if (!row.anchor) continue;
    const { hunk } = row.anchor;
    if (!resolutionsByHunk.has(hunk)) resolutionsByHunk.set(hunk, []);
    resolutionsByHunk.get(hunk).push(row);
  }
  s.resolutionsOf = (id) => resolutionsByHunk.get(id) ?? [];
  s.isFindingSaving = (id) => saving.has(id);
  s.openFiles = () => showFiles(s);
  const FINDINGS = "decide.review.hideFindings";
  try { s.showFindings = sessionStorage.getItem(FINDINGS) !== "1"; }
  catch { s.showFindings = true; }
  const byHunk = new Map();
  for (const f of sortedFindings(s)) {
    if (!f.anchor) continue;
    const { hunk } = f.anchor;
    if (!byHunk.has(hunk)) byHunk.set(hunk, []);
    byHunk.get(hunk).push(f);
  }
  s.findingsOf = (id) => s.showFindings ? byHunk.get(id) ?? [] : [];
  s.openCounts = () => openCounts(s);
  s.setFindings = (show) => {
    s.showFindings = show;
    try { sessionStorage.setItem(FINDINGS, show ? "0" : "1"); } catch {}
    for (const { el } of s.loaded.values()) el.update();
    chapters.openFindingGroups();
    s.paint();
  };

  // ---- key places: piece id → the places of its chapter that fall on it
  const places = new Map();
  s.rv.chapters.forEach((c) => c.focus.forEach((f, k) => f.pieces.forEach((id) => places.set(id, [...(places.get(id) || []), { ...f, key: `${c.id}:${k}` }]))));
  s.focusOf = (piece) => places.get(piece) || [];
  // Is anything on this page folded on the agent's word: key places or a chapter to skim.
  s.guided = s.rv.chapters.some((c) => c.focus.length) || s.spec.chapters.some((c) => c.skim);

  // ---- text that must survive a reload: the open box and the note to the verdict
  const KEY = `decide.review.${round.id}`;
  s.persist = () => {
    try {
      const keep = (s.draft?.text || "").trim() || s.note.trim();
      if (keep) sessionStorage.setItem(KEY, JSON.stringify({ draft: s.draft, note: s.note }));
      else sessionStorage.removeItem(KEY);
    } catch {}
  };
  try {
    const kept = JSON.parse(sessionStorage.getItem(KEY) || "{}");
    if (kept.draft?.hunk && (kept.draft.text || "").trim()) {
      s.draft = { ...kept.draft, view: kept.draft.hunk };
    }
    if (typeof kept.note === "string") s.note = kept.note;
  } catch {}
  holdReload("view", () => Boolean((s.draft?.text || "").trim() || s.note.trim()));
  const FULL = `decide.review.full.${round.id}`;
  try {
    s.full = sessionStorage.getItem(FULL) === "1";
  } catch {}

  // ---- what was said
  // Comments and questions as one list: a question is a dialog entry, with the agent's reply once it came.
  s.notes = () => [
    ...s.rv.comments,
    ...s.dialog.filter((d) => d.ask).map((d) => ({ id: d.id, kind: "question", hunk: d.qid, line: d.line, side: d.side, text: d.ask, reply: d.reply?.text || "", issueRefs: d.reply?.issueRefs })),
  ];
  s.notesOf = (hunk) => s.notes().filter((c) => c.hunk === hunk);
  s.counts = () => {
    const all = s.notes();
    const of = (kind) => all.filter((c) => c.kind === kind).length;
    const rejected = resolutionsOf(s).filter(row => markOf(s, row.ref) === "notFixed").length;
    const findings = findingsOf(s).filter(f => decisionOf(s, f)?.decision === "fix").length;
    const negative = decisionsOf(s).filter(d => answerOf(s, d) === "no").length;
    return { fix: of("fix") + rejected + findings + negative, nit: of("nit"), question: of("question"), open: all.filter((c) => c.kind === "question" && !c.reply).length };
  };
  // The verdict the state points to: something to fix, an open blocking finding or a failed check means
  // the change goes back; the reader may still pick another.
  s.suggested = () => {
    const n = s.counts();
    if (outdated || n.fix || blockingFindings(s).length || s.checks().failed) return "return";
    return n.nit ? "nits" : "approve";
  };
  s.checks = () => ({ failed: s.spec.checks.filter((c) => checkState(c) === "failed").length, missing: s.spec.checks.filter((c) => checkState(c) === "missing").length, total: s.spec.checks.length });
  // Chapter id → how many notes sit on its pieces.
  const chapterOf = new Map(s.rv.chapters.flatMap((c) => c.ids.map((id) => [id, c.id])));
  s.byChapter = () => {
    const out = new Map();
    for (const c of s.notes()) if (chapterOf.has(c.hunk)) out.set(chapterOf.get(c.hunk), (out.get(chapterOf.get(c.hunk)) || 0) + 1);
    return out;
  };
  const isRead = (id) => Object.hasOwn(s.rv.read, id);

  // ---- screen
  document.body.classList.add("review-mode");
  document.body.classList.remove("no-toc");
  $("#bar").hidden = true;
  const title = renderTitle(s);
  const rail = renderRail(s);
  s.route = renderRoute(s);
  const bar = renderBar(s);
  s.reveal = (el) => {
    const bounds = el.getBoundingClientRect();
    if (bounds.bottom <= bar.el.getBoundingClientRect().top && bounds.top >= 0) return;
    el.scrollIntoView({ block: "center", behavior: "instant" });
  };
  const chapters = createChapters(s);
  const chapterButton = h("button.chip.cr-chapters-button", {
    type: "button", "aria-label": t("cr.rail"), "aria-expanded": "false", "aria-controls": "cr-chapters-menu",
  }, t("cr.rail"), bar.compact, iconEl("chevron"));
  const chapterMenu = h("div.cr-chapters-menu.glass", { id: "cr-chapters-menu", hidden: true });
  const chapterNav = h("div.cr-chapters-nav", {}, chapterButton, chapterMenu);
  const closeChapters = () => {
    chapterMenu.hidden = true;
    chapterButton.setAttribute("aria-expanded", "false");
  };
  chapterButton.addEventListener("click", () => {
    chapterMenu.hidden = !chapterMenu.hidden;
    chapterButton.setAttribute("aria-expanded", String(!chapterMenu.hidden));
    if (!chapterMenu.hidden) rail.el.querySelector("button")?.focus({ preventScroll: true });
  });
  chapterNav.addEventListener("mousedown", (e) => {
    const button = e.target.closest("button");
    if (!button || e.button !== 0) return;
    // Safari moves focus to the page on button presses, which closes the picker before click.
    e.preventDefault();
    button.focus({ preventScroll: true });
  });
  chapterMenu.addEventListener("keydown", (e) => {
    if (e.key !== "Escape") return;
    e.preventDefault();
    e.stopPropagation();
    closeChapters();
    chapterButton.focus();
  });
  chapterMenu.addEventListener("click", (e) => { if (e.target.closest(".cr-rail-item")) closeChapters(); });
  const onOutsideClick = (e) => {
    if (!chapterNav.contains(e.target)) closeChapters();
  };
  document.addEventListener("click", onOutsideClick);
  chapterNav.addEventListener("focusout", (e) => {
    if (!chapterNav.contains(e.relatedTarget)) closeChapters();
  });
  const narrow = matchMedia("(max-width: 1179px)");
  const moveRail = () => {
    closeChapters();
    (narrow.matches ? chapterMenu : $("#toc")).replaceChildren(rail.el);
  };
  narrow.addEventListener("change", moveRail);
  moveRail();
  const overview = renderOverview(s);
  const task = liveTaskFlow(round, (id, o) => o.place >= 0 ? s.goPlace(id, o.place) : s.go("ch:" + id), () => {
    outdated = task.outdated;
    bar.paint();
    refreshVerdict?.();
  });
  if (s.rv.snapshot.workingTree) overview.prepend(workingScope(s, () => env.switchTo(round.id)));
  if (task.el) overview.prepend(task.el);
  overview.querySelector(".cr-details").append(h("p.cr-thread-hint", {}, h("button.link-btn", {
    type: "button", onclick: () => document.querySelector(".round-thread-button")?.click(),
  }, t("thread.reviewLink"))));
  $("#main").replaceChildren(h("div.cr-view", {}, eyebrow({ ...env, help: openKeys }), title.el, overview, chapters.el, bar.el));
  $(".cr-stats", bar.el).before(chapterNav);
  document.title = $(".cr-title").textContent + " — decide";
  window.scrollTo({ top: 0, behavior: "instant" });

  s.paint = () => {
    title.paint();
    rail.paint();
    bar.paint();
    chapters.paint();
    paintDecisions(s);
    paintResolutions(s);
    overview.querySelectorAll(".cr-finding").forEach(el => el.paint());
    const toggle = overview.querySelector(".cr-finding-toggle");
    if (toggle) {
      setLabel(toggle, t(s.showFindings ? "cr.reviewers.hide" : "cr.reviewers.show"));
      toggle.setAttribute("aria-pressed", String(s.showFindings));
    }
  };

  // ---- moving around
  const stops = () => [...document.querySelectorAll(".cr-view [data-stop]")];
  const stopEl = (id) => stops().find((el) => el.dataset.stop === id);
  let jump = 0;
  s.go = async (id) => {
    const ticket = ++jump;
    await chapters.prepare(id);
    if (ticket !== jump) return;
    const el = stopEl(id);
    if (!el) return;
    s.current = id;
    el.scrollIntoView({ behavior: "instant", block: "start" });
    el.focus?.({ preventScroll: true });
    rail.paint();
    arrive(el.querySelector(".cr-ch-head, summary"));
  };
  s.goPiece = async (id, key) => {
    const ticket = ++jump;
    const el = await chapters.piece(id, key);
    if (!el || ticket !== jump) return;
    s.current = key;
    el.setAttribute("tabindex", "-1");
    el.scrollIntoView({ behavior: "instant", block: "start" });
    el.focus({ preventScroll: true });
    s.paint();
    arrive(el.querySelector(".cr-hunk-bar"));
  };
  s.goRisk = (risk, i) => {
    if (!s.spec.chapters.some(c => c.id === risk.chapter)) return s.goReport("risks", i);
    return Number.isInteger(risk.place) ? s.goPlace(risk.chapter, risk.place) : s.go(`ch:${risk.chapter}`);
  };
  s.goReviewers = id => s.goReport("reviewers", id);
  s.goReport = (key, id) => {
    ++jump;
    const section = overview.show(key);
    const target = key === "risks" ? section.querySelectorAll(".cr-risks > li")[id]
      : id && [...section.querySelectorAll("[data-finding], [data-resolution]")].find(card => (card.dataset.finding ?? card.dataset.resolution) === id);
    const el = target || section;
    s.current = "overview";
    el.setAttribute("tabindex", "-1");
    el.scrollIntoView({ behavior: "instant", block: "start" });
    el.focus({ preventScroll: true });
    rail.paint();
  };
  s.goFinding = async (f) => {
    const ticket = ++jump;
    if (!s.showFindings) s.setFindings(true);
    const { hunk, line } = f.anchor;
    const key = ownerOf(s, hunk);
    const el = await chapters.piece(hunk, key, { unfold: false });
    if (!el || ticket !== jump) return;
    const row = [...el.querySelectorAll(`tr.cr-note[data-key="new:${line}"] .cr-finding`)].find(node => node.dataset.finding === f.id);
    if (!row) return;
    s.current = key.startsWith("mech:") ? "mech" : key;
    row.setAttribute("tabindex", "-1");
    row.scrollIntoView({ behavior: "instant", block: "center" });
    row.focus({ preventScroll: true });
    rail.paint();
    arrive(row);
  };
  s.goResolution = async (resolution) => {
    const ticket = ++jump;
    const { hunk } = resolution.anchor;
    const key = ownerOf(s, hunk);
    const el = await chapters.piece(hunk, key, { unfold: false });
    if (!el || ticket !== jump) return;
    const mark = [...el.querySelectorAll(".cr-resolution-mark [data-resolution]")].find(node => node.dataset.resolution === resolution.ref);
    if (!mark) return;
    s.current = key.startsWith("mech:") ? "mech" : key;
    mark.setAttribute("tabindex", "-1");
    mark.scrollIntoView({ behavior: "instant", block: "center" });
    mark.focus({ preventScroll: true });
    rail.paint();
    arrive(mark);
  };
  s.goPlace = async (chapter, k) => {
    const ticket = ++jump;
    await chapters.prepare(`ch:${chapter}`);
    const row = await chapters.place(chapter, k);
    if (!row || ticket !== jump) return;
    s.current = `ch:${chapter}`;
    row.scrollIntoView({ behavior: "instant", block: "center" });
    row.setAttribute("tabindex", "-1");
    row.focus({ preventScroll: true });
    play(row.firstElementChild, [
      { backgroundColor: "color-mix(in srgb, var(--place) 25%, var(--place-soft))" },
      { backgroundColor: "var(--place-soft)" },
    ], { duration: 640 });
    rail.paint();
  };
  // The whole diff, nothing folded, or back to the key places. The chapter being read stays in place.
  s.progress = () => rail.paint();
  s.setFull = async (on) => {
    if (s.fullLoading) return;
    const anchor = stopEl(s.current);
    const top = anchor?.getBoundingClientRect().top;
    s.full = on;
    try {
      if (on) sessionStorage.setItem(FULL, "1");
      else sessionStorage.removeItem(FULL);
    } catch {}
    s.fullLoading = on;
    rail.paint();
    const ready = await chapters.redraw();
    s.fullLoading = false;
    if (on && !ready) {
      s.full = false;
      try { sessionStorage.removeItem(FULL); } catch {}
    }
    rail.paint();
    const now = anchor?.getBoundingClientRect().top;
    if (top !== undefined && now !== top) scrollBy({ top: now - top, behavior: "instant" });
  };
  s.goFolds = async (key) => {
    await chapters.prepare(`ch:${s.spec.chapters.at(-1)?.id}`);
    const el = key ? stopEl(key) : document.getElementById("cr-folds");
    el?.scrollIntoView({ behavior: reduced.matches ? "auto" : "smooth", block: "start" });
  };
  // The stop whose top passed the middle of the screen is the one being read.
  let ticking = false;
  const onScroll = () => {
    if (ticking) return;
    ticking = true;
    requestAnimationFrame(() => {
      ticking = false;
      const line = innerHeight / 2;
      const passed = stops().filter((el) => el.getBoundingClientRect().top <= line);
      const stop = passed.at(-1)?.dataset.stop || "overview";
      const now = stop === "rest" ? "rest" : stop.startsWith("mech:") ? "mech" : stop;
      if (now === s.current) return;
      s.current = now;
      rail.paint();
    });
  };
  addEventListener("scroll", onScroll, { passive: true });
  const chapterIds = s.spec.chapters.map((c) => c.id);
  const order = ["overview", ...chapterIds.map((id) => `ch:${id}`)];
  // From the folded groups below the chapters, a step back lands on the last chapter.
  const step = (delta) => {
    const i = order.includes(s.current) ? order.indexOf(s.current) : order.length;
    s.go(order[Math.max(0, Math.min(order.length - 1, i + delta))]);
  };

  // ---- the server's side of the state
  // A live reply can beat the snapshot fetched after sending a question.
  // That snapshot may still have useful chapter marks, so order the dialog separately.
  let dialogSeq = s.seq;
  function applyDialog(next, seq = dialogSeq) {
    if (!next || seq < dialogSeq) return false;
    dialogSeq = seq;
    s.dialog = next;
    return true;
  }

  // Events and reads may land out of order: an older picture never replaces a newer one.
  function setReview(review, seq = 0) {
    if (seq && seq < s.seq) return;
    s.seq = Math.max(s.seq, seq);
    const coverage = { ...s.rv.coverage };
    for (const [id, value] of Object.entries(review.coverage ?? {})) if (coverage[id] !== "opened") coverage[id] = value;
    const oldComments = new Set(s.rv.comments.map(c => c.id));
    s.arrivingComments = new Set(review.comments?.filter(c => !oldComments.has(c.id)).map(c => c.id));
    s.rv = { ...s.rv, decisions: review.decisions ?? s.rv.decisions, findingDecisions: review.findingDecisions ?? s.rv.findingDecisions, resolutionOwners: review.resolutionOwners ?? s.rv.resolutionOwners, comments: review.comments ?? s.rv.comments, read: review.read ?? s.rv.read, coverage, ...(review.newer !== undefined ? { newer: review.newer } : {}) };
    s.paint();
    s.arrivingComments = null;
  }
  const failed = (e) => {
    // The round ended elsewhere (another tab, the agent): show what it became.
    if (e.status === 409 || e.status === 404) return env.switchTo(round.id);
    toast(t("cr.failed"));
  };
  let active = true;
  let requested = 0;
  let applied = 0;
  let checking = false;
  async function refresh(onlyEvidence = false) {
    if (onlyEvidence && checking) return;
    const request = ++requested;
    if (onlyEvidence) checking = true;
    try {
      const d = await getRound(round.id);
      if (!active || request < applied) return;
      applied = request;
      if (d.seq < s.seq) {
        if (d.flow?.outdated?.length && !outdated) task.setFlow(d.flow);
        return;
      }
      if (d.status !== "pending" || d.review?.snapshot?.head !== s.rv.snapshot.head) return env.switchTo(round.id);
      task.setFlow(d.flow);
      if (onlyEvidence && d.seq === s.seq) {
        if (d.review.newer?.head !== s.rv.newer?.head) {
          s.rv.newer = d.review.newer;
          title.paint();
        }
        return;
      }
      applyDialog(d.dialog, d.seq);
      setReview(d.review, d.seq);
    } catch {}
    finally { if (onlyEvidence) checking = false; }
  }

  s.saveFinding = (id, decision, reason) => {
    if (saving.has(id)) return false;
    const pending = saveFinding(s.id, { id, decision, reason })
      .then(async () => { await refresh(); return true; })
      .catch((e) => { failed(e); return false; })
      .finally(() => { saving.delete(id); s.paint(); });
    saving.set(id, pending);
    s.paint();
    return pending;
  };

  s.saveResolution = (ref, value) => {
    if (resolving.has(ref)) return;
    const owner = markOf(s, ref) === value ? null : value;
    const pending = saveResolution(s.id, { ref, owner })
      .then(async () => { await refresh(); return true; })
      .catch(e => { failed(e); return false; })
      .finally(() => { resolving.delete(ref); paintResolutions(s); });
    resolving.set(ref, pending);
    paintResolutions(s);
  };

  // ---- the box
  function closeBox() {
    const hunk = s.draft?.hunk;
    s.draft = null;
    s.box = null;
    s.persist();
    if (hunk) chapters.paintPiece(hunk);
  }
  s.closeDraft = closeBox;
  s.compose = (d) => {
    // A box with words in it is not thrown away for a click: not on another line, not on its own.
    if (s.draft && (s.draft.text || "").trim()) {
      const same = s.draft.hunk === d.hunk && s.draft.line === d.line && s.draft.side === d.side;
      if (!same) toast(t("cr.oneBox"));
      s.box?.scrollIntoView({ behavior: reduced.matches ? "auto" : "smooth", block: "center" });
      return s.box?.focusText();
    }
    if (s.draft) closeBox();
    s.draft = { text: "", ...d };
    s.box = composer(s);
    chapters.paintPiece(d.hunk);
    s.box.focusText();
    s.reveal(s.box);
    arrive(s.box);
  };
  s.send = async () => {
    const d = s.draft;
    const text = (d?.text || "").trim();
    if (!d || !text || s.sending) return;
    s.sending = true;
    const at = Number.isInteger(d.line) ? { line: d.line, side: d.side } : {};
    try {
      if (d.kind === "question") await reviewAsk(round.id, { question: d.hunk, text, ...at });
      else await reviewComment(round.id, d.edit ? { id: d.edit, kind: d.kind, text } : { hunk: d.hunk, kind: d.kind, text, ...at });
    } catch (e) {
      return failed(e);
    } finally {
      // The write is complete. Refreshing this comment must not block sending the next one.
      s.sending = false;
    }
    if (s.draft === d && d.text.trim() === text) closeBox();
    if (d.kind === "question") toast(t(s.listening ? "cr.askSent" : "cr.askKept"));
    await refresh();
  };
  s.remove = async (id) => {
    try {
      await reviewUncomment(round.id, id);
      await refresh();
    } catch (e) {
      failed(e);
    }
  };
  s.answerDecision = (d, value) => {
    const key = `${d.chapter}:${d.at}`;
    if (answering.has(key)) return;
    const answer = answerOf(s, d) === value ? null : value;
    const pending = saveDecision(round.id, { chapter: d.chapter, at: d.at, answer })
      .then(async () => { await refresh(); return true; })
      .catch(e => { failed(e); return false; })
      .finally(() => { answering.delete(key); paintDecisions(s); });
    answering.set(key, pending);
    paintDecisions(s);
  };
  s.toggleRead = async (chapter) => {
    const read = !isRead(chapter);
    try {
      await reviewRead(round.id, chapter, read);
      await refresh();
      // Reading on: the next chapter is where the eye goes.
      const at = chapterIds.indexOf(chapter);
      const next = [...chapterIds.slice(at + 1), ...chapterIds.slice(0, at)].find(id => !isRead(id));
      if (read && next) s.go(`ch:${next}`);
    } catch (e) {
      failed(e);
    }
  };

  // ---- the verdict
  s.verdict = async (focusNote = false) => {
    const writes = [...answering.values(), ...saving.values(), ...resolving.values()];
    if (writes.length && (await Promise.all(writes)).includes(false)) return;
    if (modalOpen()) return;
    if ((s.draft?.text || "").trim()) {
      toast(t("cr.unsent"));
      s.box?.scrollIntoView({ behavior: reduced.matches ? "auto" : "smooth", block: "center" });
      return s.box?.focusText();
    }
    let verdict = s.suggested();
    const n = s.counts();
    const checks = s.checks();
    const unread = s.spec.chapters.filter((c) => !isRead(c.id));
    const title = h("h2.modal-title");
    const text = h("p");
    const alerts = h("div.cr-alerts");
    const changed = outdatedVerdictNotice(!outdated);
    const confirm = h("button.btn.primary", { type: "button", onclick: () => submit() });
    const note = h("textarea", { rows: 3, id: "cr-verdict-note", "data-autofocus": focusNote ? true : null, placeholder: t("cr.notePh") });
    note.value = s.note;
    note.addEventListener("input", () => {
      s.note = note.value;
      s.persist();
    });
    // The suggested verdict is selected. Changing it updates the warnings before confirmation.
    const seg = h(
      "div.cr-seg",
      { role: "group", "aria-label": t("cr.verdictLabel") },
      ["return", "nits", "approve"].map((v) => h("button", { type: "button", dataset: { verdict: v }, "data-autofocus": !focusNote && v === verdict, onclick: () => pick(v) }, t(`cr.v.${v}`))),
    );
    const alert = (kind, level, ...body) => h(`div.cr-alert${level === "danger" ? ".danger" : ""}`, { dataset: { alert: kind } }, body);
    function decisionWarning(kind, level, places) {
      if (!places.length) return null;
      return alert(kind, level, t(`cr.alert.${kind}`, places.length), " ", h("button.link-btn", { type: "button", onclick: () => { close(); s.goPlace(places[0].chapter, places[0].index); } }, t("cr.goPlace")));
    }
    function pick(v) {
      if (v !== "return" && outdated) return;
      verdict = v;
      slideSelection(seg, () => {
        for (const b of seg.children) b.setAttribute("aria-pressed", String(b.dataset.verdict === v));
      });
      text.textContent = t(`cr.vText.${v}`);
      const approving = v !== "return";
      const unmarked = resolutionsOf(s).filter(row => markOf(s, row.ref) === null).length;
      const failed = s.spec.checks.filter((c) => checkState(c) === "failed");
      // What stands against an approval comes first and in red; what is only worth knowing follows.
      alerts.replaceChildren(
        ...[
          ...(approving ? reviewerWarnings(s, close, "blocking") : []),
          approving && failed.length > 0 && alert("checks", "danger", h("b", {}, t("cr.alert.failed", failed.length)), " ", t("cr.alert.failedText"),
            h("ul.cr-alert-list", {}, failed.map((c) => h("li", {}, h("code", {}, c.command), " ", h("span.cr-hint", {}, t("cr.exit", c.exit)))))),
          approving && n.fix > 0 && alert("fix", "danger", h("b", {}, t("cr.alert.fix", n.fix)), " ", t("cr.alert.fixText")),
          approving && decisionWarning("decisionNo", "danger", decisionsOf(s).filter((d) => answerOf(s, d) === "no")),
          approving && decisionWarning("decisions", "warn", decisionsOf(s).filter((d) => answerOf(s, d) === null)),
          approving && unmarked > 0 && alert("resolution", "warn", t("cr.followup.unmarked", unmarked), " ",
            h("button.link-btn", { type: "button", onclick: () => { close(); s.goReport("resolved"); } }, t("cr.followup.seeReplies"))),
          approving && s.rv.snapshot.workingTree?.expandedFrom && alert("expanded", "warn", t("scope.expanded")),
          approving && s.rv.newer && (s.rv.snapshot.workingTree ? alert("newer", "danger", t("scope.changed")) : alert("newer", "warn", t("cr.alert.newer", s.rv.snapshot.head.slice(0, 7), s.rv.newer.head.slice(0, 7)))),
          approving && checks.missing > 0 && alert(failed.length ? "checks-missing" : "checks", "warn", h("b", {}, t("cr.alert.missing", checks.missing)), " ", t("cr.alert.missingText")),
          approving && !checks.total && alert("checks", "warn", h("b", {}, t("cr.alert.noChecks")), " ", t("cr.alert.noChecksText")),
          approving && unread.length > 0 && alert("unread", "warn", h("b", {}, t("cr.alert.unread", unread.length, s.spec.chapters.length)), " ", unread.map((c) => `«${c.title}»`).join(", ")),
          approving && coverageWarning(s, () => { close(); s.openFiles(); }),
          ...(approving ? reviewerWarnings(s, close, "process") : []),
          v === "return" && !n.fix && !n.nit && !n.question && alert("empty", "warn", h("b", {}, t("cr.alert.empty")), " ", t("cr.alert.emptyText")),
        ].filter(Boolean),
      );
      const against = approving && alerts.querySelector(".cr-alert.danger");
      confirm.classList.toggle("caution", Boolean(against));
      confirm.textContent = t(against && v === "approve" ? "cr.vDo.anyway" : `cr.vDo.${v}`);
      syncApproval();
    }
    function syncApproval() {
      const focused = document.activeElement;
      const blocked = outdated && verdict !== "return";
      const returnOption = seg.querySelector('[data-verdict="return"]');
      changed.hidden = !outdated;
      seg.classList.toggle("choose-return", blocked);
      for (const b of seg.children) {
        b.disabled = outdated && b !== returnOption;
        const pressed = String(!b.disabled && b.dataset.verdict === verdict);
        if (b.getAttribute("aria-pressed") !== pressed) b.setAttribute("aria-pressed", pressed);
      }
      const auto = seg.querySelector("[data-autofocus]:disabled");
      if (auto) {
        auto.removeAttribute("data-autofocus");
        returnOption.setAttribute("data-autofocus", "");
      }
      confirm.disabled = blocked || Boolean(verdict !== "return" && s.rv.snapshot.workingTree && s.rv.newer);
      title.textContent = t(blocked ? "cr.verdictLabel" : `cr.vTitle.${verdict}`);
      text.hidden = blocked;
      alerts.hidden = blocked;
      const disabledChoice = (seg.contains(focused) || focused === confirm) && focused.disabled;
      if (disabledChoice || (blocked && alerts.contains(focused))) returnOption.focus({ preventScroll: true });
    }
    let busy = false;
    async function submit() {
      if (busy || confirm.disabled) return;
      busy = true;
      const choice = verdict;
      try {
        if ((await Promise.all([...answering.values(), ...saving.values(), ...resolving.values()])).includes(false)) return;
        await coverage.flush();
        if (choice !== "return" && outdated) return;
        const res = await submitRound(round.id, { verdict: choice, ...(s.rv.snapshot.workingTree && { version: s.rv.snapshot.head }), ...(s.note.trim() ? { note: s.note.trim() } : {}) });
        s.note = "";
        s.persist();
        close();
        env.finished(round.id, res.result);
      } catch (e) {
        if (e.status === 409) {
          if (choice !== "return" && s.spec.outcomes?.length) {
            await refresh();
            if (!active || outdated) return;
          }
          close();
          env.switchTo(round.id);
        } else toast(t("toast.sendFailed"));
      } finally { busy = false; }
    }
    note.addEventListener("keydown", (e) => {
      if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
        e.preventDefault();
        e.stopPropagation();
        submit();
      }
    });
    const close = openModal(
      h(
        "div.cr-verdict",
        {},
        title,
        h("p.cr-verdict-commit", {}, s.rv.snapshot.workingTree ? t("scope.title") + " · " + s.rv.snapshot.head.slice(0, 10) : t("cr.commit", s.rv.snapshot.head.slice(0, 7), s.rv.snapshot.headRef || "HEAD")),
        seg,
        text,
        changed,
        alerts,
        // the tally of comments, when there is one: three zeros say what the line above already said
        n.fix + n.nit + n.question > 0 && h(
          "ul",
          {},
          h("li", {}, h("span.cr-kind.fix", {}, t("cr.kind.fix")), n.fix),
          h("li", {}, h("span.cr-kind.nit", {}, t("cr.kind.nit")), n.nit),
          h("li", {}, h("span.cr-kind.question", {}, t("cr.kind.question")), n.question, n.open > 0 && h("span.cr-hint", {}, t("cr.openQuestions", n.open))),
        ),
        h("label.cr-note-label", { for: "cr-verdict-note" }, t("cr.noteLabel")),
        note,
        h("div.modal-actions", {}, h("button.btn.ghost", { type: "button", onclick: () => close() }, t("cr.cancel")), confirm),
      ), { onClose: () => { refreshVerdict = null; } },
    );
    refreshVerdict = syncApproval;
    pick(verdict);
  };
  // ---- keys: J/K and R come through main.js; Esc here closes an empty box
  const onKey = (e) => {
    if (["n", "т"].includes(e.key.toLowerCase()) && !e.ctrlKey && !e.metaKey && !e.altKey &&
        !modalOpen() && !e.target.closest?.("input, textarea, select, [contenteditable]")) {
      e.preventDefault();
      closeChapters();
      s.route.jump();
      return;
    }
    if (e.key === "Escape" && !chapterMenu.hidden && !modalOpen()) {
      e.preventDefault();
      closeChapters();
      chapterButton.focus();
      return;
    }
    if (e.key !== "Escape" || modalOpen() || e.target.closest?.("input, textarea")) return;
    if (s.draft && !(s.draft.text || "").trim()) closeBox();
  };
  document.addEventListener("keydown", onKey);
  // Back on the page after a while: the branch may have a commit this review does not show.
  const onShow = () => document.visibilityState === "visible" && refresh(true);
  document.addEventListener("visibilitychange", onShow);
  window.addEventListener("focus", onShow);
  const reconnect = onEvent("reconnect", () => refresh());
  const journal = task.watchJournal(() => refresh(true));
  const freshness = s.spec.outcomes?.length ? setInterval(onShow, 3000) : null;

  function openKeys() {
    const close = openModal(
      h(
        "div.help",
        {},
        h("h2.modal-title", {}, t("keys.title")),
        h("dl.keys", {}, KEYS.map(([k, d]) => [h("dt", {}, h("kbd", {}, t(k))), h("dd", {}, t(d))])),
        h("div.modal-actions", {}, h("button.btn.primary", { type: "button", onclick: () => close() }, t("keys.ok"))),
      ),
    );
  }

  // Whole-file context resets on reload, so put the draft under the line in its owning hunk.
  if (s.draft) {
    const { hunk } = s.draft;
    const box = composer(s);
    s.box = box;
    chapters.piece(hunk, ownerOf(s, hunk), { unfold: false }).then(() => s.reveal(box));
  }
  const coverage = trackCoverage(s, failed);
  s.paint();
  if (s.full) s.setFull(true);

  return {
    id: round.id,
    mode: "review",
    spec: s.spec,
    setDialog(next, seq) {
      const had = new Set(s.dialog.filter((d) => d.reply).map((d) => d.id));
      if (!applyDialog(next, seq)) return;
      s.arrivingReplies = new Set(next.filter(d => d.reply && !had.has(d.id)).map(d => d.id));
      if (s.arrivingReplies.size) toast(t("cr.replied"));
      s.paint();
      s.arrivingReplies = null;
    },
    setReview,
    setListening(on) {
      if (s.listening === on) return;
      s.listening = on;
      s.paint();
    },
    step,
    toggleRead: () => s.current.startsWith("ch:") && s.toggleRead(s.current.slice(3)),
    help: openKeys,
    finish: () => (modalOpen() ? null : s.verdict()),
    stop() {
      active = false;
      clearInterval(freshness);
      reconnect();
      journal();
      coverage.stop();
      document.removeEventListener("keydown", onKey);
      document.removeEventListener("click", onOutsideClick);
      document.removeEventListener("visibilitychange", onShow);
      window.removeEventListener("focus", onShow);
      removeEventListener("scroll", onScroll);
      jump++;
      narrow.removeEventListener("change", moveRail);
      chapters.stop();
      document.body.classList.remove("review-mode");
      $("#toc").replaceChildren();
      holdReload("view", () => false);
    },
  };
}
