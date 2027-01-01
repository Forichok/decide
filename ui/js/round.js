// round.js — one round on screen: answer state, the ctx object the question
// widgets talk to, sections, the closing comment block and the bottom bar.

import { motionAllowed } from "./motion.js";
import { h, icon, $, $$ } from "./dom.js";
import { shortcut, t } from "./i18n.js";
import { md } from "./md.js";
import { issueCards } from "./issues/index.js";
import { renderMedia } from "./media.js";
import { hasQuick, quickEdits } from "./quick.js";
import { questionFinder } from "./jump.js";
import { taskFlow } from "./task-flow.js";
import { taskPanel } from "./brief.js";
import { renderQuestion, syncQuestion } from "./question.js";
import { noteArea, paintFiles } from "./extras.js";
import { credit, renderHeader } from "./header.js";
import { renderToc, syncProgress, syncToc, trackCurrent } from "./nav.js";
import { openLightbox, openModal, openZoom, toast } from "./overlays.js";
import { emptyAnswer, isResolved, isVisible, planAnswers, progress, withLists, withRecommendation } from "./logic.js";
import { askAgent, holdReload, keepAnswer, markSeen, restoreItem, sendWords, submitRound, uploadFile } from "./net.js";
import { seenReporter, watchSeen } from "./seen.js";
import { paintRemoved, paintState, resolve, sigOf } from "./states.js";

const MAX_UPLOAD = 24 * 1024 * 1024;

// Where the reader was on this round (sessionStorage: survives a reload of this tab, nothing else).
const SCROLL_KEY = (id) => `decide-scroll:${id}`;

// A live ask already travels in its own event. Attaching an "explain"
// flag to a plan or amendment would either discard an unfinished edit or
// give the agent and the journal conflicting decisions. Ask for a fresh
// confirmation while preserving all proposed changes.
function afterQuestion(q, a) {
  if (q.type === "plan" && a.planAction) {
    const edits = a.edits || [];
    a.planDraft = edits.length ? { edits, entry: null } : null;
    a.edits = [];
    a.planAction = null;
    a.touched = false;
  }
  a.flag = q.type === "plan" || q.amends ? null : "explain";
}

// env.store: the page's store (store.js). Answers, notes and flags are saved one question at a time through
// it; the round-level part (closing comment, its files, time spent) is the round's draft.
export function mountRound(data, env) {
  const store = env.store;
  // The store takes the round's answers, notes and flags (and its seq), with this tab's unsaved writes on top.
  const round = store.adopt(data);
  const { spec } = round;
  // What the agent's patches did to the items (view.items) is part of the spec the page shows, a reload included.
  mergeItems(spec, round.view);
  spec.estimateMin = round.view?.estimateMin ?? spec.estimateMin;
  const draft = round.draft || {};
  // A round from before 3.0 keeps every answer in its draft; the server reads those into `answers` too.
  const saved = round.answers || draft.answers || {};
  const answers = {};
  for (const q of spec.questions) answers[q.id] = { ...emptyAnswer(q), ...(saved[q.id] || {}) };
  const loadedAt = Date.now();
  const s = {
    comment: draft.comment || "",
    commentFiles: draft.commentFiles || [],
    files: new Map([...(draft.files || []), ...Object.entries(round.files || {})]),
    ui: { quick: quickEdits(round.id), note: new Set(), other: new Set(), ask: new Set(), askDraft: noteMap((qid, text) => store.saveNote(round.id, qid, text).catch(() => {})) },
  };
  // A question being written for the agent comes back with its box open.
  for (const [qid, text] of Object.entries(round.notes || {})) {
    if (!text || !spec.questions.some((q) => q.id === qid)) continue;
    s.ui.askDraft.load(qid, text);
    s.ui.ask.add(qid);
  }
  const live = Boolean(round.live);
  if (live) for (const q of spec.questions) {
    if ((q.type === "plan" || q.amends) && answers[q.id].flag === "explain")
      afterQuestion(q, answers[q.id]);
  }
  const sendingAsks = new Set();
  // Nothing on this view lives only in page memory: what is typed is saved, and the store holds a reload
  // until it is on disk. This replaces the holder of the view before (a swipe round's).
  holdReload("view", () => false);
  // Reactive rounds: the server's view, ghosts the user brought back, answers the user kept.
  const react = { view: round.view || null, restored: new Set(), kept: new Map(), viewSig: new Map() };
  const stamp = () => {
    react.viewSig = new Map((react.view?.stale || []).map((qid) => [String(qid), sigOf(answers[qid])]));
  };
  stamp();
  const states = () => resolve(spec, answers, react.view, react);
  // Live "explain" means "waiting for the agent": drop it once every ask on the question has a reply.
  // Returns the questions it changed.
  const settleExplain = (dialog) => {
    const changed = [];
    for (const [qid, a] of Object.entries(answers)) {
      const asks = dialog.filter((d) => d.qid === qid);
      if (a.flag === "explain" && asks.length && asks.every((d) => d.reply)) {
        a.flag = null;
        changed.push(qid);
      }
    }
    return changed;
  };
  if (live) settleExplain(round.dialog || []);
  const qById = new Map(spec.questions.map((q) => [q.id, q]));
  const itemSig = new Map(spec.questions.map((q) => [q.id, JSON.stringify(q)]));
  const card = (qid) => document.getElementById(`q-${qid}`);
  let tracker = null;
  const elapsed = () => Math.round((draft.elapsedSec || 0) + (Date.now() - loadedAt) / 1000);

  const ctx = {
    // The type modules (ui/js/types) load under Node, so the page's own strings and media renderer come in here.
    t,
    renderMedia,
    issueCards,
    answers,
    live,
    // An exported file has no daemon to keep attachments: no file buttons, no mark-up.
    offline: Boolean(env.offline),
    dialog: round.dialog || [],
    glossary: spec.glossary,
    question: qid => qById.get(qid),
    available(q) {
      const st = states();
      if (qById.get(q.id) !== q || st.ghosts.has(q.id) || !isVisible(q, answers, st.forced)) return [];
      return q.options.filter(o => !st.removed.get(q.id)?.has(o.id));
    },
    ui: s.ui,
    files: s.files,
    set(qid, patch, { quiet = false } = {}) {
      const a = answers[qid];
      // The daemon reads the request for alternatives from note. Keep the
      // independent note separate while that request is active.
      if (patch.flag === "none" && a.flag !== "none") a.noteBeforeNone = a.note;
      const undoNone = a.flag === "none" && "flag" in patch && patch.flag !== "none";
      if (("selected" in patch || "other" in patch) && hasQuick(qById.get(qid))) {
        patch = { ...patch, condition: s.ui.quick.switchPick(qid, a, { ...a, ...patch }) };
      }
      Object.assign(a, patch);
      if (undoNone) {
        a.note = a.noteBeforeNone || "";
        delete a.noteBeforeNone;
      }
      if (quiet) syncOne(qid);
      else syncAll();
      persist(qid);
    },
    openNote(qid) {
      s.ui.note.add(qid);
      syncOne(qid);
      focusIn(qid, ".note-wrap textarea");
    },
    openOther(qid) {
      s.ui.other.add(qid);
      syncOne(qid);
      focusIn(qid, ".other-input");
    },
    pickFile: (qid) => pickFiles((f) => ctx.attach(qid, f)),
    async attach(qid, file) {
      if (file.size > MAX_UPLOAD) return toast(t("upload.tooBig"));
      try {
        const up = await uploadFile(round.id, file);
        s.files.set(up.path, { url: up.url, name: up.name, type: up.type || file.type || "" });
        if (qid) {
          answers[qid].attachments = [...answers[qid].attachments, up.path];
          s.ui.note.add(qid);
          syncOne(qid);
          persist(qid);
        } else {
          s.commentFiles = [...s.commentFiles, up.path];
          paintComment();
          persistRound();
        }
        toast(t("upload.done", up.name));
      } catch (e) {
        toast(t(e.offline ? "upload.offline" : "upload.failed"));
      }
    },
    // Notes pinned on one mockup of this question (see media.js pinLayer).
    pins(qid, src) {
      return {
        listEl: h("ol.pv-list", { hidden: true }),
        list: () => (answers[qid].pins || []).filter((p) => p.src === src),
        add(pin) {
          answers[qid].pins = [...(answers[qid].pins || []), { src, ...pin }];
          syncOne(qid);
          persist(qid);
        },
        remove(pin) {
          answers[qid].pins = answers[qid].pins.filter((p) => p !== pin);
          syncOne(qid);
          persist(qid);
        },
      };
    },
    restore(qid) {
      react.restored.add(qid);
      syncAll();
      restoreItem(round.id, qid).catch(() => {});
    },
    keep(qid) {
      react.kept.set(qid, sigOf(answers[qid]));
      syncAll();
      keepAnswer(round.id, qid).catch(() => {});
    },
    answerAgain(qid) {
      react.kept.delete(qid);
      s.ui.quick.forget(qid);
      delete answers[qid].noteBeforeNone;
      Object.assign(answers[qid], emptyAnswer(qById.get(qid)), { condition: "", revisit: "" });
      syncAll();
      persist(qid);
      card(qid)?.scrollIntoView({ block: "center", behavior: motionAllowed() ? "smooth" : "auto" });
    },
    removeFile(qid, path) {
      answers[qid].attachments = answers[qid].attachments.filter((p) => p !== path);
      syncOne(qid);
      persist(qid);
    },
    applyRecommended(qid) {
      const q = qById.get(qid);
      ctx.set(qid, { ...withRecommendation(q, answers[qid]), flag: null });
    },
    toggleFlag(qid, flag) {
      const a = answers[qid];
      if (flag === "explain" && live) {
        if (sendingAsks.has(qid)) return;
        return s.ui.ask.has(qid) ? ctx.closeAsk(qid) : ctx.ask(qid);
      }
      const next = a.flag === flag ? null : flag;
      if (next === "explain") {
        s.ui.note.add(qid);
        afterQuestion(qById.get(qid), a);
      }
      ctx.set(qid, { flag: next });
      if (next === "explain") focusIn(qid, ".note-wrap textarea");
    },
    ask(qid) {
      const selection = window.getSelection();
      if (!s.ui.askDraft.get(qid) && selection?.rangeCount && !selection.isCollapsed &&
          card(qid)?.contains(selection.getRangeAt(0).commonAncestorContainer)) {
        const phrase = selection.toString().trim().slice(0, 500);
        if (phrase) s.ui.askDraft.set(qid, t("dlg.quote", phrase));
      }
      s.ui.ask.add(qid);
      syncOne(qid);
      focusIn(qid, ".ask-input");
    },
    closeAsk(qid) {
      if (sendingAsks.has(qid)) return;
      s.ui.ask.delete(qid);
      syncOne(qid);
      focusIn(qid, ".q-explain");
    },
    async sendAsk(qid, text) {
      if (sendingAsks.has(qid)) return;
      sendingAsks.add(qid);
      const form = card(qid)?.querySelector(".ask-box");
      const lock = (busy) => {
        if (!form) return;
        form.setAttribute("aria-busy", String(busy));
        $(".ask-input", form).readOnly = busy;
        for (const button of $$("button", form)) button.disabled = busy;
      };
      lock(true);
      try {
        const res = await askAgent(round.id, qid, text);
        if (!ctx.dialog.some((d) => d.id === res.id)) ctx.dialog = [...ctx.dialog, { id: res.id, qid, ask: text, seen: false, reply: null }];
        s.ui.askDraft.delete(qid);
        // Asking for detail must not undo an explicit skip, delegation or deferral.
        const pending = ctx.dialog.some((d) => d.qid === qid && !d.reply);
        if (pending && !answers[qid].flag) {
          afterQuestion(qById.get(qid), answers[qid]);
          persist(qid);
        }
        syncAll();
        return true;
      } catch {
        toast(t("ask.offline"));
      } finally {
        sendingAsks.delete(qid);
        lock(false);
      }
    },
    lightbox: (images, i, qid, opts = {}) => openLightbox(images, i, { ...opts, onAnnotate: env.offline ? undefined : (file) => ctx.attach(qid || null, file) }),
    canMark: !env.offline,
    zoom: openZoom,
    toast,
    shake(qid) {
      const c = card(qid);
      c?.classList.remove("shake");
      void c?.offsetWidth;
      c?.classList.add("shake");
    },
  };

  // K8 knobs (tune.js): the agent's knobs entry from the view, "in words", and an image knob's file uploaded
  // with the round (the answer keeps its path; s.files maps it to the URL the mockup gets).
  Object.assign(ctx, {
    knobsOf: (qid) => react.view?.knobs?.[qid] ?? null,
    words: (qid, text) => sendWords(round.id, qid, text),
    async uploadKnob(file) {
      if (file.size > MAX_UPLOAD) throw Object.assign(new Error("too big"), { tooBig: true });
      const up = await uploadFile(round.id, file);
      s.files.set(up.path, { url: up.url, name: up.name, type: up.type || file.type || "" });
      return up;
    },
  });

  function focusIn(qid, sel) {
    requestAnimationFrame(() => card(qid)?.querySelector(sel)?.focus());
  }

  // One question's answer; a failure the store cannot retry (the round is finished) shows on the next state.
  function persist(qid) {
    // Older pages also wrote a separate flag. It would override a later pick on submission.
    if (store.state(round.id).flags[qid]) store.saveFlag(round.id, qid, null).catch(() => {});
    store.saveAnswer(round.id, qid, answers[qid]).catch(() => {});
  }

  function persistRound() {
    store.saveDraft(round.id, { comment: s.comment, commentFiles: s.commentFiles, elapsedSec: elapsed() }).catch(() => {});
  }

  // Another tab (or this one before a reload) changed a question: the card shows it, unless the user is
  // typing in it right now; then only its state is synced and their text stays.
  function onRemote(state, changed) {
    for (const qid of changed) {
      const q = qById.get(qid);
      if (!q) continue;
      const a = answers[qid];
      for (const k of Object.keys(a)) delete a[k];
      Object.assign(a, emptyAnswer(q), state.answers[qid] || {});
      const text = state.notes[qid] || "";
      s.ui.askDraft.load(qid, text);
      if (text) s.ui.ask.add(qid);
      const c = card(qid);
      if (c && !c.contains(document.activeElement)) {
        const fresh = renderQuestion(q, Number($(".q-idx .n", c)?.textContent) || 1, ctx);
        c.replaceChildren(...fresh.childNodes);
        c.className = fresh.className;
      }
    }
    syncAll();
  }
  const unsubscribe = store.subscribe(round.id, onRemote);

  function syncOne(qid) {
    const c = card(qid);
    if (c) {
      syncQuestion(c, qById.get(qid), ctx);
      const st = states();
      paintState(c, qById.get(qid), st, ctx, h, t);
      paintRemoved(c, qById.get(qid), st, answers);
    }
    syncChrome();
  }

  function syncAll() {
    let n = 0;
    const st = states();
    for (const q of spec.questions) {
      const c = card(q.id);
      if (!c) continue;
      // A question that no longer applies stays where it was, grey, with its reason (see states.js).
      c.hidden = false;
      if (!st.ghosts.has(q.id)) $(".q-idx .n", c).textContent = String(++n);
      syncQuestion(c, q, ctx);
      paintState(c, q, st, ctx, h, t);
      paintRemoved(c, q, st, answers);
    }
    for (const sec of $$(".sec")) sec.hidden = $$(".card", sec).every((c) => c.hidden);
    syncChrome();
  }

  // Defer replacing the controls under the caret until focus leaves this card.
  // Read the latest version then, even if several patches arrived meanwhile.
  function afterEditing(e) {
    const c = e.currentTarget;
    if (c.contains(e.relatedTarget)) return;
    queueMicrotask(() => {
      if (!c.isConnected || c.contains(document.activeElement)) return;
      refreshCard(c.dataset.qid);
      syncOne(c.dataset.qid);
    });
  }
  function refreshCard(qid) {
    const c = card(qid);
    if (!c) return;
    const editingAsk = $(".thread", c)?.contains(document.activeElement);
    if (!editingAsk && c.contains(document.activeElement)) {
      c.addEventListener("focusout", afterEditing);
      return;
    }
    c.removeEventListener("focusout", afterEditing);
    const q = qById.get(qid);
    const fresh = renderQuestion(q, Number($(".q-idx .n", c)?.textContent) || 1, ctx);
    if (editingAsk) {
      // Preserve the live textarea (including its caret and undo history)
      // while refreshing every control that refers to the previous options.
      for (const selector of [".q-head", ".q-content", ".actions"]) {
        $(selector, c).replaceWith($(selector, fresh));
      }
    } else c.replaceChildren(...fresh.childNodes);
    c.className = fresh.className;
    itemSig.set(qid, JSON.stringify(q));
  }

  // A patch can add new cards and change the content of existing ones.
  function paintItems() {
    const before = spec.questions.map((q) => q.id);
    const { added, removed } = mergeItems(spec, react.view);
    for (const qid of removed) {
      card(qid)?.remove();
      qById.delete(qid);
      itemSig.delete(qid);
    }
    for (const q of spec.questions) {
      qById.set(q.id, q);
      if (!answers[q.id]) answers[q.id] = { ...emptyAnswer(q), ...(store.state(round.id).answers?.[q.id] || {}) };
    }
    const changed = spec.questions.filter((q) => itemSig.has(q.id) && itemSig.get(q.id) !== JSON.stringify(q)).map((q) => q.id);
    for (const qid of changed) refreshCard(qid);
    for (const qid of added) {
      if (card(qid)) continue;
      const q = qById.get(qid);
      const c = renderQuestion(q, spec.questions.indexOf(q) + 1, ctx);
      const prev = spec.questions.slice(0, spec.questions.indexOf(q)).reverse().map((x) => card(x.id)).find(Boolean);
      const sec = q.section && document.getElementById(`s-${q.section}`);
      if (prev && (!sec || sec.contains(prev))) prev.after(c);
      else if (sec) sec.append(c);
      else if (prev) prev.after(c);
      else ($(".sec.loose") || $(".sec", main) || $("#final")).prepend(c);
      itemSig.set(qid, JSON.stringify(q));
      tracker?.follow?.(c);
    }
    if (added.length || spec.questions.map((q) => q.id).join() !== before.join()) renderToc(spec, env.go);
  }

  const finder = questionFinder({ spec, ctx, states, go: env.go });
  let panel = null;
  // The brief the agent wrote with a patch wins over the one the spec opened with.
  const briefOf = () => (Array.isArray(react.view?.brief) ? react.view.brief : spec.brief);
  // The spec without its ghosts: what the count, the segments and the footer are about.
  const liveSpec = (st) => ({ ...spec, questions: spec.questions.filter((q) => !st.ghosts.has(q.id)) });
  function syncChrome() {
    const st = states();
    panel?.paint(spec.questions.filter((q) => !st.ghosts.has(q.id) && isVisible(q, answers, st.forced) && !isResolved(q, answers[q.id])).map((q) => q.title));
    const active = liveSpec(st);
    const p = progress(active, answers, st.forced);
    if (!panel && briefOf()?.length) {
      panel = taskPanel(spec, briefOf());
      $("#main").children[0]?.after(panel.el);
    }
    panel?.setBrief(briefOf());
    paintCheck(st);
    finder.sync();
    ctx.syncPair?.();
    const left = p.total - p.resolved;
    syncToc(spec, answers, tracker?.get(), st.forced);
    const bar = $("#bar");
    syncProgress(active, answers, tracker?.get(), env.go, st.forced);
    bar.classList.toggle("complete", left === 0);
    const singlePlan = active.questions.length === 1 && active.questions[0].type === "plan";
    document.body.classList.toggle("plan-mode", singlePlan);
    const action = $(".bar-done", bar);
    if (action) {
      const editing = singlePlan && answers[active.questions[0].id]?.planDraft?.entry;
      const caption = !singlePlan ? t("bar.done") : !left ? t("plan.toSend") : t(editing ? "plan.toEdit" : "plan.toConfirm");
      if (action.firstChild?.nodeType === 3) action.firstChild.nodeValue = caption;
      action.title = singlePlan ? caption : t("bar.doneTitle");
    }
    document.title = `${left ? `(${left}) ` : "✓ "}${spec.title} — decide`;
  }

  // "N answers to check" in the footer; it opens the list.
  function paintCheck(st) {
    const btn = $(".bar-check");
    if (!btn) return;
    btn.hidden = st.stale.size === 0;
    btn.textContent = t("check.count", st.stale.size);
  }

  function openCheck() {
    const st = states();
    if (!st.stale.size) return;
    const close = openModal(
      h(
        "div.check",
        {},
        h("h2.modal-title", {}, t("check.title")),
        h("p", {}, t("check.sub")),
        h(
          "ul.check-list",
          {},
          [...st.stale].map(([qid, why]) =>
            h(
              "li.check-row",
              {},
              h("div.check-q", {}, qById.get(qid)?.title || qid),
              why && h("div.check-why", {}, why),
              h(
                "div.check-acts",
                {},
                h("button.btn.sm", { type: "button", onclick: () => (close(), ctx.keep(qid), states().stale.size && openCheck()) }, t("state.keep")),
                h("button.btn.sm", { type: "button", onclick: () => (close(), ctx.answerAgain(qid)) }, t("state.again")),
                h("button.link-btn", { type: "button", onclick: () => (close(), env.go(qid)) }, t("check.go")),
              ),
            ),
          ),
        ),
      ),
    );
  }

  const onCurrent = () => {
    const st = states();
    syncToc(spec, answers, tracker?.get(), st.forced);
    syncProgress(liveSpec(st), answers, tracker?.get(), env.go, st.forced);
  };

  // ---- render
  const main = $("#main");
  const numbered = [];
  const cardsFor = (qs) => qs.map((q) => (numbered.push(q), renderQuestion(q, numbered.length, ctx)));
  const loose = spec.questions.filter((q) => !q.section);
  const blocks = [];
  if (loose.length) blocks.push(h("div.sec.loose", {}, cardsFor(loose)));
  for (const sec of spec.sections) {
    const qs = spec.questions.filter((q) => q.section === sec.id);
    if (!qs.length) continue;
    blocks.push(
      h(
        "section.sec",
        { id: `s-${sec.id}` },
        h("header.sec-head", {}, h("h2.sec-title", {}, sec.title), sec.intro && h("div.sec-intro.rich", { html: md(sec.intro, spec.glossary) })),
        cardsFor(qs),
      ),
    );
  }
  const commentFilesBox = h("div.files");
  const paintComment = () => paintFiles(commentFilesBox, s.commentFiles, s.files, (p) => {
    s.commentFiles = s.commentFiles.filter((x) => x !== p);
    paintComment();
    persistRound();
  });
  const final = h(
    "section.final",
    { id: "final" },
    h("h2.sec-title", {}, t("final.title")),
    h("p.final-sub", {}, t("final.sub")),
    noteArea(t("final.placeholder"), s.comment, ctx, (v) => {
      s.comment = v;
      persistRound();
    }, (f) => ctx.attach(null, f)),
    !env.offline && h("div.final-tools", {}, h("button.chip.ghost", { type: "button", html: `${icon("clip")}${t("final.attach")}`, onclick: () => pickFiles((f) => ctx.attach(null, f)) })),
    commentFilesBox,
  );
  panel = briefOf()?.length ? taskPanel(spec, briefOf()) : null;
  const planOnly = spec.questions.length === 1 && spec.questions[0].type === "plan";
  const header = renderHeader(spec, { ...env, planOnly, answers, live, listening: round.listening });
  const flow = taskFlow(round);
  const notes = planOnly ? h("details.plan-comment-box", { open: Boolean(s.comment || s.commentFiles.length) },
    h("summary", {}, h("span", { html: icon("plus") }), t("plan.attachments")), final) : final;
  main.replaceChildren(header, ...(flow ? [flow] : []), ...(panel ? [panel.el] : []), ...blocks, notes, credit());
  paintComment();
  document.body.classList.toggle("no-toc", spec.questions.length < 4);
  renderToc(spec, env.go);
  renderBar(env, openCheck, finder.open);
  const pickText = () => {
    const node = document.getSelection()?.anchorNode;
    const element = node?.nodeType === 1 ? node : node?.parentElement;
    element?.closest(".plan-reading")?.readSelection?.();
  };
  if (spec.questions.some(q => q.type === "plan")) document.addEventListener("selectionchange", pickText);
  const stopStatus = showSaving(store);
  tracker = trackCurrent(onCurrent);
  syncAll();
  const stopScroll = keepScroll(round.id, () => spec.questions.map((q) => card(q.id)).filter((c) => c && !c.hidden));
  // What the user has seen goes to the server in batches: an agent's patch then greys it out, never drops it.
  const reporter = seenReporter((ids) => markSeen(round.id, ids), { known: round.view?.seen || [] });
  const seen = watchSeen(reporter);
  const watchCards = () => seen.observe(spec.questions.map((q) => card(q.id)).filter((c) => c && !c.hidden));
  watchCards();

  return {
    id: round.id,
    spec,
    answers,
    ctx,
    card,
    question: ctx.question,
    plan(fill) {
      const st = states();
      return planAnswers(liveSpec(st), answers, { fill, forced: st.forced });
    },
    comment: () => s.comment,
    payload: (final) => ({ answers: final, comment: s.comment.trim(), attachments: s.commentFiles, elapsedSec: elapsed() }),
    submit: (payload) => reporter.settle(() => submitRound(round.id, payload)),
    find: finder.open,
    focusPendingEdit() {
      for (const q of spec.questions) {
        if (q.type !== "plan" && !q.amends) continue;
        const el = card(q.id);
        if (!el || el.hidden || el.classList.contains("st-ghost")) continue;
        if (sendingAsks.has(q.id)) return true;
        const pending = el.querySelector(".ask-input");
        if (pending?.value.trim()) {
          pending.focus();
          pending.scrollIntoView({ block: "center" });
          toast(t("plan.askDraft"));
          return true;
        }
      }
      const single = document.body.classList.contains("plan-mode");
      for (const plan of $$(".card:not([hidden]):not(.st-ghost) .plan", main)) {
        if (plan.focusPending?.(single)) return true;
      }
      const input = $(".card:not([hidden]):not(.st-ghost) .quick-panel[data-dirty]:not([hidden]) .quick-input", main);
      if (!input) return false;
      input.focus({ preventScroll: true });
      input.scrollIntoView({ block: "center" });
      toast(t("quick.unfinished"));
      return true;
    },
    current: () => tracker.get(),
    setCurrent: (qid) => tracker.set(qid),
    // New agent replies clear the "explain" mark: the user can now decide.
    setDialog(next) {
      const answered = new Set(ctx.dialog.filter((d) => d.reply).map((d) => d.id));
      ctx.dialog = next;
      for (const d of next.filter((x) => x.reply && !answered.has(x.id))) toast(t("toast.replied", qById.get(d.qid)?.title || d.qid));
      const settled = settleExplain(next);
      syncAll();
      for (const qid of settled) persist(qid);
    },
    firstOpen: () => {
      const st = states();
      return spec.questions.find((q) => !st.ghosts.has(q.id) && !isResolved(q, answers[q.id]))?.id;
    },
    // Reactive rounds: the server's view arrives (state event or reload); Done waits for unchecked answers.
    setView(view) {
      react.view = view || null;
      if (Number.isFinite(view?.estimateMin) && view.estimateMin !== spec.estimateMin) {
        spec.estimateMin = view.estimateMin;
        header.setEstimate(spec.estimateMin);
      }
      stamp();
      paintItems();
      syncAll();
      watchCards();
    },
    toCheck: () => [...states().stale.keys()],
    openCheck,
    // settled: the round has its result, so the server takes no more "seen" marks for it
    stop: ({ settled = false } = {}) => {
      document.removeEventListener("selectionchange", pickText);
      document.body.classList.remove("plan-mode");
      tracker.stop();
      unsubscribe();
      stopStatus();
      stopScroll();
      seen.stop({ settled });
      if (settled) s.ui.quick.clear();
    },
  };
}

// Folds view.items into spec.questions in place: a changed item replaces its question, an added one is
// inserted after the item before it. Returns the ids of both.
function mergeItems(spec, view) {
  const changed = [];
  const added = [];
  const items = Array.isArray(view?.items) ? view.items : [];
  let at = -1;
  for (const e of items) {
    const item = e?.item && withLists(e.item);
    if (!item || item.id == null) continue;
    const id = String(item.id);
    const i = spec.questions.findIndex((q) => q.id === id);
    if (i >= 0) {
      if (JSON.stringify(spec.questions[i]) !== JSON.stringify(item)) {
        spec.questions[i] = item;
        changed.push(id);
      }
      at = i;
    } else {
      spec.questions.splice(at + 1, 0, item);
      added.push(id);
      at += 1;
    }
  }
  // An item the view no longer lists was removed before the user saw it: it leaves the page (a seen one
  // stays as a ghost, so it is still listed).
  const removed = [];
  if (items.length) {
    const listed = new Set(items.map((e) => String(e?.item?.id ?? e?.id)));
    for (let i = spec.questions.length - 1; i >= 0; i--) {
      if (!listed.has(spec.questions[i].id)) removed.push(spec.questions.splice(i, 1)[0].id);
    }
  }
  return { changed, added, removed };
}

// The unsent question to the agent, per question: a Map whose set and delete also save the text as the
// question's note (dialog.js writes it as the user types); load() takes a saved text without saving it again.
function noteMap(save) {
  const map = new Map();
  return Object.assign(map, {
    set(qid, text) {
      const before = Map.prototype.get.call(map, qid) || "";
      Map.prototype.set.call(map, qid, text);
      if ((text || "") !== before) save(qid, text || "");
      return map;
    },
    delete(qid) {
      const had = Map.prototype.get.call(map, qid);
      const out = Map.prototype.delete.call(map, qid);
      if (had) save(qid, "");
      return out;
    },
    load(qid, text) {
      if (text) Map.prototype.set.call(map, qid, text);
      else Map.prototype.delete.call(map, qid);
    },
  });
}

// "Saved" / "Saving…" / "Not saved, retrying" in the bar, from the store's status. Empty until the first write.
function showSaving(store) {
  const el = $(".bar-save");
  let wrote = store.status() !== "saved";
  const paint = (status) => {
    if (status !== "saved") wrote = true;
    if (!el) return;
    el.textContent = wrote ? t(`save.${status}`) : "";
    el.dataset.status = status;
  };
  paint(store.status());
  return store.onStatus(paint);
}

// The card at the top of the screen and how far it sits from the top, kept per round for this tab, and put
// back when the round is shown again (a reload included). Pictures that load late move nothing: the
// position is a card, not a pixel count.
function keepScroll(id, cards) {
  let storage = null;
  try {
    storage = window.sessionStorage;
    history.scrollRestoration = "manual";
  } catch {}
  const read = () => {
    try {
      return JSON.parse(storage?.getItem(SCROLL_KEY(id)) || "null");
    } catch {
      return null;
    }
  };
  const save = () => {
    const top = cards().find((c) => c.getBoundingClientRect().bottom > 80);
    try {
      storage?.setItem(SCROLL_KEY(id), JSON.stringify(top ? { qid: top.dataset.qid, offset: Math.round(top.getBoundingClientRect().top), y: Math.round(scrollY) } : { y: Math.round(scrollY) }));
    } catch {}
  };
  const was = read();
  let frame = 0, settle = 0;
  let restoring = Boolean(was);
  if (was) {
    // Restore instantly. Correct late layout only if the reader hasn't moved on.
    const put = () => {
      const c = was.qid && document.getElementById(`q-${was.qid}`);
      const top = c && !c.hidden ? scrollY + c.getBoundingClientRect().top - (was.offset || 0) : was.y || 0;
      window.scrollTo({ top, behavior: "instant" });
    };
    frame = requestAnimationFrame(() => {
      frame = 0;
      put();
      const position = scrollY;
      settle = setTimeout(() => {
        if (scrollY === position) put();
        restoring = false;
        save();
      }, 300);
    });
  }
  const onScroll = () => {
    if (restoring || frame) return;
    frame = requestAnimationFrame(() => {
      frame = 0;
      save();
    });
  };
  window.addEventListener("scroll", onScroll, { passive: true });
  window.addEventListener("pagehide", save);
  return () => {
    cancelAnimationFrame(frame);
    clearTimeout(settle);
    if (!restoring || settle) save();
    window.removeEventListener("scroll", onScroll);
    window.removeEventListener("pagehide", save);
  };
}

function renderBar(env, openCheck, find) {
  const bar = $("#bar");
  bar.hidden = false;
  bar.replaceChildren(
    h(
      "div.bar-inner",
      {},
      h("div.bar-status", {}, h("button.bar-jump", { type: "button", title: t("jump.title"), "aria-label": t("jump.title"), "aria-haspopup": "dialog", onclick: find },
        h("span", { html: icon("search") }), h("span.bar-count")), h("button.link-btn.bar-check", { type: "button", hidden: true, onclick: openCheck }), h("div.bar-segs", { role: "group", "aria-label": t("progress.label") }), h("div.bar-hint", {}, h("span.hint-keys", {}, t("progress.keys")), h("span.hint-touch", {}, t("progress.touch")), h("span.hint-ready", {}, t("progress.ready"))), h("div.bar-save", { role: "status", "aria-live": "polite" })),
      h(
        "div.bar-actions",
        {},
        // A phone has room for one word; the button keeps its full name for a screen reader there.
        h("button.btn.ghost.bar-cancel", { type: "button", "aria-label": t("bar.cancel"), onclick: env.cancel }, h("span.long", {}, t("bar.cancel")), h("span.short", { html: icon("x") })),
        h("button.btn.ghost.bar-next", { type: "button", title: t("bar.nextTitle"), "aria-label": t("bar.nextTitle"), html: `<span>${t("bar.next")}</span>${icon("down")}`, onclick: env.nextOpen }),
        h("button.btn.primary.bar-done", { type: "button", title: t("bar.doneTitle"), html: `${t("bar.done")}<kbd>${shortcut("⌘↵")}</kbd>`, onclick: env.submit }),
      ),
    ),
  );
}

export function hideBar() {
  $("#bar").hidden = true;
  $("#toc").replaceChildren();
  document.body.classList.add("no-toc");
}

function pickFiles(onFile) {
  const input = h("input", { type: "file", multiple: true, hidden: true });
  input.addEventListener("change", () => {
    [...input.files].forEach(onFile);
    input.remove();
  });
  document.body.append(input);
  input.click();
}
