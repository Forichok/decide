// swipe/index.js — the swipe interview on screen: the deck in the middle (← → pick a side, ↑ skips,
// ↓ asks the agent to explain, Space folds the what/how/why answers, Enter types an own answer,
// Backspace takes the last answer back), the brief the agent keeps rewriting on the left, and its
// confidence on top. Answers go out one by one; the agent's pushes come back as "deck". At the end
// the user can leave a closing note or ask the agent to dig deeper.
//
// The parts: brief.js (the left column), deck.js (stack, keys), card.js (one card), end.js (no card
// left, the closing note). They share one state object `s` made here.

import { h, icon, $ } from "../dom.js";
import { t } from "../i18n.js";
import { eyebrow } from "../header.js";
import { hideBar } from "../round.js";
import { modalOpen, openLightbox, openModal, openZoom, toast } from "../overlays.js";
import { askAgent, digDeeper, getRound, holdReload, keepAnswer, markSeen, restoreItem, submitRound, swipeCard } from "../net.js";
import { seenReporter } from "../seen.js";
import { resolve, sigOf, swipeQueues } from "../states.js";
import { createBrief } from "./brief.js";
import { createDeck } from "./deck.js";
import { confirmFinish, finishPreview } from "./end.js";
import { openHistory } from "./history.js";

const SWIPE_KEYS = [
  ["←  →", "sw.helpPick"],
  ["↑", "sw.helpSkip"],
  ["↓", "sw.helpExplain"],
  ["␣", "sw.helpFacets"],
  ["↵", "sw.helpOwn"],
  ["⌫", "sw.helpUndo"],
  ["Esc", "sw.helpEnough"],
];

export function mountSwipe(round, env) {
  const s = {
    round,
    deck: round.spec,
    server: round.swipe || { answers: {}, fresh: [], thinking: false, batches: 0 },
    dialog: round.dialog || [],
    listening: round.listening !== false,
    // Answers sent but not yet confirmed by the daemon: card → {side} or {undo: true}.
    inflight: new Map(),
    pinned: null, // a card brought back by undo goes first
    asking: null, // card id with the "explain" box open
    writing: null, // card id with the "own answer" box open
    askSending: new Set(),
    editing: null,
    savingEdit: false,
    note: "", // the closing note, shared by the done screen and the "Enough" dialog
    finishing: false,
    digging: false, // a "Dig deeper" request is on its way
    facetsOpen: false,
    arrived: new Set(), // cards the agent just added: they slide into the stack
    media: { toast, lightbox: (images, i) => openLightbox(images, i), zoom: openZoom },
  };
  // Cards the user answered here, newest last: Backspace walks back through them.
  const trail = Object.entries(s.server.answers)
    .sort((a, b) => a[1].at - b[1].at)
    .map(([id]) => id);
  let answerSeq = round.seq;
  let deckSeq = round.seq;
  const writes = new Map();
  let deltaTimer = null;
  let stopped = false;

  function remember(id) {
    const index = trail.indexOf(id);
    if (index !== -1) trail.splice(index, 1);
    trail.push(id);
  }

  // HTTP replies and deck events carry the same answers, but can arrive in either order.
  function confirmAnswers(answers, seq) {
    if (seq < answerSeq) return;
    s.server.answers = answers;
    answerSeq = seq;
  }

  async function sendSwipe(body) {
    const { answers, seq } = await swipeCard(round.id, body);
    confirmAnswers(answers, seq);
  }

  function writeCard(id, choice, send) {
    if (!choice.undo) {
      const card = s.byId().get(id);
      choice.issueRefs = [...new Set([card, card?.[choice.side]].flatMap(node => node?.issueRefs ?? []))];
    }
    s.inflight.set(id, choice);
    const previous = writes.get(id);
    const sent = (previous ? previous.catch(() => {}) : Promise.resolve()).then(send).finally(() => {
      if (writes.get(id) === sent) {
        writes.delete(id);
        s.inflight.delete(id);
      }
    });
    writes.set(id, sent);
    return sent;
  }

  // ---- text that must survive a reload: the closing note, an own answer, a question to the agent
  const KEY = `decide.swipe.${round.id}`;
  const store = {
    read() {
      try {
        return JSON.parse(sessionStorage.getItem(KEY) || "{}");
      } catch {
        return {};
      }
    },
    write(v) {
      try {
        if (v) sessionStorage.setItem(KEY, JSON.stringify(v));
        else sessionStorage.removeItem(KEY);
      } catch {}
    },
  };
  const saved = store.read();
  const drafts = new Map(Object.entries(saved.cards || {}));
  s.note = saved.note || "";
  const hasDrafts = () => Boolean(s.note.trim() || drafts.size);
  s.persist = () => store.write(hasDrafts() ? {
    note: s.note, cards: Object.fromEntries(drafts), asking: s.asking, writing: s.writing, editing: s.editing, pinned: s.pinned,
  } : null);
  s.draft = (id, kind) => drafts.get(id)?.[kind] || "";
  s.ownValue = (id) => {
    const savedAnswer = s.editing?.id === id && s.answers()[id];
    return drafts.get(id)?.own ?? (savedAnswer?.side === "own" ? savedAnswer.text : "");
  };
  s.saveDraft = (id, kind, value) => {
    const card = { ...drafts.get(id) };
    if (value?.trim() || (value != null && kind === "own" && s.answers()[id]?.side === "own")) card[kind] = value;
    else delete card[kind];
    if (Object.keys(card).length) drafts.set(id, card);
    else drafts.delete(id);
    s.persist();
  };
  holdReload("view", hasDrafts);

  // How long the front card has been read: only while the tab is visible and no ask or own-answer box is open.
  const reading = { card: null, ms: 0, since: null };
  const readTick = () => {
    const now = performance.now();
    if (reading.since !== null) reading.ms += now - reading.since;
    reading.since = !document.hidden && !s.asking && !s.writing ? now : null;
  };
  // A card counts as seen once it is shown: an agent's push that drops it then leaves a ghost.
  const seen = seenReporter((ids) => markSeen(round.id, ids), { known: s.server.view?.seen || [] });
  s.readFor = (id) => {
    seen.add(id);
    if (reading.card === id) return readTick();
    Object.assign(reading, { card: id, ms: 0, since: null });
    readTick();
  };
  document.addEventListener("visibilitychange", readTick);

  s.answers = () => {
    const out = { ...s.server.answers };
    for (const [id, a] of s.inflight) {
      if (a.undo) delete out[id];
      else out[id] = a;
    }
    return out;
  };
  s.byId = () => new Map(s.deck.cards.map((c) => [c.id, c]));
  // Ghost cards (rules, the agent's push) leave the queue; answers to check come back at the end.
  const norm = (a) => (a ? { side: a.side, text: a.text } : a);
  const staleSignatures = (view, answers) => new Map((view?.stale || []).map((id) => [id, sigOf(norm(answers[id]))]));
  s.react = { restored: new Set(), kept: new Map(), viewSig: staleSignatures(s.server.view, s.server.answers) };
  s.states = () => {
    const a = s.answers();
    const view = s.server.view || {};
    const dropped = Object.entries(s.deck.ghosts || {}).map(([id, reason]) => ({ id, reason }));
    const plain = Object.fromEntries(Object.entries(a).map(([id, v]) => [id, norm(v)]));
    return resolve(s.deck, plain, { ...view, ghosts: [...(view.ghosts || []), ...dropped] }, s.react);
  };
  s.isRecheck = (id) => Boolean(s.answers()[id]) && s.states().stale.has(id);
  s.queue = () => {
    const a = s.answers();
    const states = s.states();
    const { open, recheck } = swipeQueues(s.deck, Object.fromEntries(Object.entries(a).map(([id, v]) => [id, norm(v)])), states);
    const ready = recheck.filter((c) => !s.inflight.has(c.id));
    const i = s.pinned ? open.findIndex((c) => c.id === s.pinned) : -1;
    if (i > 0) open.unshift(...open.splice(i, 1));
    const edit = s.editing && a[s.editing.id] && !states.ghosts.has(s.editing.id) && s.byId().get(s.editing.id);
    if (edit) return [edit, ...open, ...ready.filter((c) => c.id !== edit.id)];
    return [...open, ...ready];
  };
  s.ghosts = () => swipeQueues(s.deck, {}, s.states()).ghosts.map((c) => ({ card: c, reason: s.states().ghosts.get(c.id) }));
  s.restore = (id) => {
    s.react.restored.add(id);
    restoreItem(round.id, id).catch(() => {});
    s.paint();
  };
  // Boxes the user left open before a reload come back on the card they were for.
  {
    s.pinned = saved.pinned || s.server.pinned || null;
    const edit = saved.editing;
    if (edit && s.answers()[edit.id] && s.byId().has(edit.id) && !s.states().ghosts.has(edit.id)) s.editing = edit;
    const top = s.queue()[0];
    if (top) {
      // Older drafts had no card ID and belonged to the front card.
      if (saved.own?.trim()) s.saveDraft(top.id, "own", saved.own);
      if (saved.ask?.trim()) s.saveDraft(top.id, "ask", saved.ask);
      if ((saved.writing === top.id || saved.own) && drafts.get(top.id)?.own !== undefined) s.writing = top.id;
      else if ((saved.asking === top.id || saved.ask) && s.draft(top.id, "ask").trim() && round.live) s.asking = top.id;
      s.persist();
    }
  }

  // ---- layout
  document.body.classList.add("swipe-mode");
  hideBar();
  const brief = createBrief(s);
  const deckView = createDeck(s);
  const confFill = h("div.sw-conf-fill");
  const confNum = h("span.sw-conf-num");
  const counter = h("span.sw-count");
  const shortCount = h("span.sw-history-short");
  const confidence = h("div.sw-conf", { title: t("sw.confTitle") },
    h("span.sw-conf-label", {}, t("sw.conf")), h("div.sw-conf-track", {}, confFill), confNum);
  const history = h("button.chip.sw-history-trigger", {
    type: "button", title: t("sw.historyTitle"), "aria-haspopup": "dialog",
    onclick: () => !s.finishing && !s.savingEdit && openHistory(s),
  }, h("span", { html: icon("history") }), counter, shortCount);
  const presence = h("span.chip.static.presence");
  const status = h("div.sw-status", { "aria-live": "polite" });
  const ticks = h("div.sw-progress", { "aria-hidden": "true" });
  const delta = h("span.chip.static.sw-delta", { hidden: true, "aria-live": "polite" });
  const meta = h("div.meta-row.sw-meta", {}, history, delta, presence, status);
  const stage = h(
    "div.sw-stage",
    {},
    eyebrow({ ...env, help: openSwipeHelp }),
    h(
      "header.sw-top",
      {},
      h("h1.sw-title", {}, s.deck.title),
      ticks,
      confidence,
      meta,
    ),
    deckView.doneBanner,
    deckView.stack,
    deckView.keys,
    deckView.foot,
  );
  const root = h("section.sw", {}, brief.el, stage);
  s.focusFinishFallback = () => ($(".sw-end [aria-haspopup=dialog]", root) || $(".sw-foot .sw-stop", root) || history).focus({ preventScroll: true });
  $("#main").replaceChildren(root);
  root.addEventListener("pointerdown", e => {
    if (!brief.el.contains(e.target)) brief.setOpen(false);
  });

  // ---- painting
  s.paint = function paint(motion) {
    if (stopped) return;
    const a = s.answers();
    const { deck } = s;
    const ghosts = s.states().ghosts;
    const live = deck.cards.filter((c) => !ghosts.has(c.id));
    if (s.editing && (ghosts.has(s.editing.id) || !a[s.editing.id] || !s.byId().has(s.editing.id))) leaveEdit();
    const completed = live.filter((c) => a[c.id]).length;
    const skipped = live.filter((c) => a[c.id]?.side === "skip").length;
    const top = s.queue()[0];
    const focus = top?.issueRefs?.length === 1;
    if (root.classList.contains("sw-focused") !== focus) {
      root.classList.toggle("sw-focused", focus);
      brief.setOpen(false);
      if (focus) meta.append(brief.el);
      else root.prepend(brief.el);
    }
    if (focus) {
      const count = Math.min(live.length, 100);
      if (ticks.childElementCount !== count) ticks.replaceChildren(...Array.from({ length: count }, () => h("i")));
      const position = Math.floor(live.indexOf(top) * count / live.length);
      [...ticks.children].forEach((tick, i) => {
        const card = live[Math.floor(i * live.length / count)];
        tick.className = i === position ? "current" : a[card.id] ? "past" : "";
      });
    }
    counter.textContent = [t("sw.count", completed - skipped, live.length), skipped && t("sw.countSkipped", skipped)].filter(Boolean).join(" · ");
    shortCount.textContent = `${t("sw.historyShort")} ${completed}/${live.length}`;
    confidence.hidden = !deck.confidence;
    history.setAttribute("aria-label", `${t("sw.historyTitle")} · ${counter.textContent}`);
    confFill.style.transform = `scaleX(${deck.confidence / 100})`;
    confFill.dataset.level = deck.confidence >= 80 ? "high" : deck.confidence >= 45 ? "mid" : "low";
    confNum.textContent = `${deck.confidence}%`;
    paintPresence();
    brief.paint(a);
    deckView.paint(motion);
    s.refreshFinish?.();
    document.title = `${s.queue().length ? `(${s.queue().length}) ` : "✓ "}${deck.title} — decide`;
  };

  function paintPresence() {
    presence.classList.toggle("live", s.listening);
    presence.classList.toggle("away", !s.listening);
    presence.textContent = t(s.listening ? "sw.live" : "sw.away");
    status.replaceChildren(...(s.server.thinking && s.listening ? [h("span.sw-think", {}, h("span.sw-dots", {}, h("i"), h("i"), h("i")), t("sw.thinking"))] : []));
  }

  const frontFacets = () => {
    const card = $(".sw-card.front", deckView.stack);
    return card && $(".sw-facets", card);
  };
  s.toggleFacets = () => {
    const grid = frontFacets();
    if (!grid) return;
    const card = grid.closest(".sw-card");
    s.facetsOpen = grid.hidden;
    grid.hidden = !s.facetsOpen;
    $(".sw-facets-toggle", card).setAttribute("aria-expanded", String(s.facetsOpen));
  };

  // New and dropped cards show for a moment next to the counter; new ones slide in behind the front card.
  function announce(added, removed) {
    s.arrived = new Set(added);
    const parts = [added.length && t("sw.added", added.length), removed && t("sw.removed", removed)].filter(Boolean);
    delta.textContent = parts.join(" · ");
    delta.classList.toggle("minus", !added.length);
    delta.hidden = false;
    delta.classList.remove("pop");
    void delta.offsetWidth;
    delta.classList.add("pop");
    clearTimeout(deltaTimer);
    deltaTimer = setTimeout(() => (delta.hidden = true), 4000);
  }

  // ---- actions
  function leaveEdit() {
    ({ asking: s.asking, writing: s.writing } = s.editing);
    s.editing = null;
    s.persist();
  }

  s.edit = (id) => {
    const savedAnswer = s.answers()[id];
    if (s.finishing || s.savingEdit || !savedAnswer || s.states().ghosts.has(id)) return;
    if (!s.editing) s.editing = { id, asking: s.asking, writing: s.writing };
    else s.editing.id = id;
    const hasQuestion = round.live && s.draft(id, "ask").trim();
    s.writing = drafts.get(id)?.own !== undefined || (savedAnswer.side === "own" && !hasQuestion) ? id : null;
    s.asking = !s.writing && hasQuestion ? id : null;
    s.persist();
    s.paint({ enter: "edit" });
    deckView.focus(".sw-card.front");
  };

  s.closeEdit = () => {
    if (!s.editing || s.savingEdit) return;
    leaveEdit();
    s.paint({ enter: "edit" });
    if (s.queue().length) deckView.focus(".sw-card.front");
    else history.focus({ preventScroll: true });
  };

  s.answer = async function answer(side, text) {
    const c = s.queue()[0];
    if (!c || s.finishing || s.savingEdit) return;
    readTick();
    const ms = reading.card === c.id ? Math.round(reading.ms) : undefined;
    const ownDraft = s.draft(c.id, "own");
    const clearOwn = () => {
      if (side === "own" && s.draft(c.id, "own") === ownDraft) s.saveDraft(c.id, "own", null);
    };
    const fail = (e) => toast(t(e.status === 409 ? "sw.closed" : e.status === 412 || e.status === 400 ? "sw.changed" : "sw.offline"));
    const send = () => sendSwipe({ card: c.id, side, ...(side === "own" ? { text } : {}), rev: c.rev || 0, ms });

    if (s.editing?.id === c.id) {
      const old = s.answers()[c.id];
      const same = old?.side === side && (side !== "own" || old.text === text);
      s.savingEdit = true;
      try {
        // The server replaces an existing answer in one event. Leave the saved answer there until then.
        if (!same) {
          const previous = writes.get(c.id);
          if (previous) await previous;
          await send();
          remember(c.id);
        } else if (s.isRecheck(c.id)) {
          await keepAnswer(round.id, c.id);
          s.react.kept.set(c.id, sigOf(norm(old)));
        }
        clearOwn();
      } catch (e) {
        fail(e);
        return;
      } finally {
        s.savingEdit = false;
      }
      return s.closeEdit();
    }

    reading.card = null;
    s.asking = null;
    s.writing = null;
    if (s.pinned === c.id) s.pinned = null;
    s.persist();
    // An answer to check: the same side keeps it; another side takes the old answer back first.
    const old = s.isRecheck(c.id) ? s.answers()[c.id] : null;
    if (old && side === old.side && side !== "own") {
      remember(c.id);
      s.react.kept.set(c.id, sigOf(norm(old)));
      keepAnswer(round.id, c.id).catch(() => {});
      return s.paint({ exit: side });
    }
    const choice = side === "own" ? { side, text, at: Date.now() } : { side, at: Date.now() };
    remember(c.id);
    const sent = writeCard(c.id, choice, () => old ? sendSwipe({ card: c.id, undo: true }).then(send) : send());
    s.paint({ exit: side });
    try {
      await sent;
      clearOwn();
      s.paint();
    } catch (e) {
      if (side === "own" && e.status !== 409 && !s.asking && !s.writing && s.queue()[0]?.id === c.id) {
        s.writing = c.id;
        s.persist();
      }
      fail(e);
      s.paint();
      return;
    }
  };

  s.undo = async function undo() {
    if (s.finishing || s.savingEdit) return;
    if (s.editing) return s.closeEdit();
    const a = s.answers();
    const ghosts = s.states().ghosts;
    const id = trail.findLast(id => a[id] && !ghosts.has(id));
    if (!id) return toast(t("sw.nothingToUndo"));
    s.asking = null;
    s.writing = null;
    s.pinned = id;
    s.persist();
    const sent = writeCard(id, { undo: true }, () => sendSwipe({ card: id, undo: true }));
    s.paint({ enter: "undo" });
    try {
      await sent;
    } catch (e) {
      if (s.pinned === id) s.pinned = null;
      toast(t(e.status === 409 ? "sw.closed" : "sw.offline"));
    }
    s.paint();
  };

  s.openAsk = ({ keyboard = false } = {}) => {
    const c = s.queue()[0];
    if (!c || !round.live || s.finishing || s.savingEdit) return;
    if (s.asking === c.id) return s.closeComposer("ask");
    s.asking = c.id;
    s.writing = null;
    s.persist();
    s.paint();
    deckView.focus(keyboard ? ".sw-ask-question .sw-ask-input" : ".sw-ask-send");
  };

  s.openOwn = () => {
    const c = s.queue()[0];
    if (!c || s.finishing || s.savingEdit) return;
    if (s.writing === c.id) return s.closeComposer("own");
    s.writing = c.id;
    s.asking = null;
    s.persist();
    s.paint();
    deckView.focus(".sw-own-input");
  };

  s.closeComposer = (kind) => {
    if (kind === "ask") s.asking = null;
    else s.writing = null;
    s.persist();
    s.paint();
    if (modalOpen()) return;
    deckView.focus(kind === "ask" ? ".sw-explain-btn" : ".sw-own");
    if (kind === "own" && !$(".sw-card.front .sw-own")?.getClientRects().length) $(".sw-key.own")?.focus();
  };

  s.sendAsk = async (qid, draft) => {
    if (s.askSending.has(qid)) return;
    const text = draft.trim();
    s.askSending.add(qid);
    s.paint();
    try {
      const res = await askAgent(round.id, qid, text);
      if (!s.dialog.some((d) => d.id === res.id)) s.dialog = [...s.dialog, { id: res.id, qid, ask: text, seen: false, reply: null }];
      const unchanged = s.draft(qid, "ask").trim() === text;
      if (s.asking === qid && unchanged) s.closeComposer("ask");
      if (unchanged) s.saveDraft(qid, "ask", "");
    } catch {
      toast(t("sw.askOffline"));
    } finally {
      s.askSending.delete(qid);
      s.paint();
    }
  };

  // "Dig deeper": the deck stays open and the agent comes back with a stricter round of cards.
  s.dig = async () => {
    if (s.finishing || s.digging || s.server.digging) return;
    s.digging = true;
    s.paint();
    try {
      await digDeeper(round.id, s.note.trim());
      s.note = "";
      s.persist();
      toast(t("sw.deeperSent"));
    } catch (e) {
      toast(t(e.status === 409 ? "sw.closed" : "sw.offline"));
    }
    s.digging = false;
    s.paint();
  };

  s.finishDrafts = () => {
    const cards = s.byId();
    const a = s.answers();
    const ghosts = s.states().ghosts;
    return [...drafts].flatMap(([id, draft]) => {
      const card = cards.get(id);
      const current = norm(a[id]);
      const available = Boolean(card && !ghosts.has(id));
      const own = draft.own?.trim();
      const ask = draft.ask?.trim();
      const answerDraft = own !== undefined && (own || current?.side === "own") && (current?.side !== "own" || current.text !== own);
      return [
        answerDraft && { id, title: card?.title || id, rev: card?.rev || 0, current, kind: "own", text: own, available },
        ask && { id, title: card?.title || id, rev: card?.rev || 0, kind: "ask", text: ask, available: available && round.live },
      ].filter(Boolean);
    });
  };

  s.resumeDraft = ({ id, kind }) => {
    if (s.answers()[id]) s.edit(id);
    else {
      if (s.editing) leaveEdit();
      s.pinned = id;
    }
    s.writing = kind === "own" ? id : null;
    s.asking = kind === "ask" ? id : null;
    s.persist();
    s.paint();
    deckView.focus(kind === "own" ? ".sw-own-input" : ".sw-ask-question .sw-ask-input");
  };

  async function refreshForFinish() {
    const latest = await getRound(round.id);
    if (latest.status === "pending") applyDeck(latest.spec, latest.swipe, latest.seq);
    else s.finishedElsewhere = true;
    return latest;
  }

  async function recoverFinish(error) {
    if (error.data?.swipeChanged) {
      try {
        await refreshForFinish();
      } catch {
        // The stream or the next attempt can refresh the preview.
      }
      return "changed";
    }
    if (error.status === 409 && Array.isArray(error.data?.stale)) {
      s.closeFinish?.();
      toast(t("sw.checkFirst", error.data.stale.length));
      return;
    }
    return "failed";
  }

  s.saveFinishDraft = async (entry) => {
    if (s.finishing || s.savingEdit || s.finishedElsewhere) return;
    s.savingEdit = true;
    s.refreshFinish?.();
    try {
      await Promise.all(writes.values());
      const latest = await refreshForFinish();
      if (stopped || !s.closeFinish || s.finishedElsewhere) return;
      if (!s.finishDrafts().some((draft) => sigOf(draft) === sigOf(entry))) return "changed";
      await sendSwipe({ card: entry.id, side: "own", text: entry.text, rev: entry.rev, swipeSeq: latest.seq });
      remember(entry.id);
      if (s.draft(entry.id, "own").trim() === entry.text) s.saveDraft(entry.id, "own", null);
      if (s.editing?.id === entry.id) leaveEdit();
      else if (s.writing === entry.id) s.writing = null;
      s.persist();
    } catch (error) {
      return await recoverFinish(error);
    } finally {
      s.savingEdit = false;
      s.paint();
    }
  };

  s.submitFinish = async (expected, acceptsDraft) => {
    if (s.finishing || s.savingEdit || s.finishedElsewhere || s.finishDrafts().some((draft) => !acceptsDraft(draft))) return;
    s.finishing = true;
    s.refreshFinish?.();
    try {
      await Promise.all(writes.values());
      const latest = await refreshForFinish();
      if (stopped || !s.closeFinish || s.finishedElsewhere) return;
      if (sigOf(finishPreview(s)) !== expected || s.finishDrafts().some((draft) => !acceptsDraft(draft))) return "changed";
      const res = await submitRound(round.id, { swipeSeq: latest.seq, ...(s.note.trim() && { note: s.note.trim() }) });
      store.write(null);
      if (!stopped) {
        s.closeFinish?.();
        env.finished(round.id, res.result);
      }
    } catch (error) {
      return await recoverFinish(error);
    } finally {
      s.finishing = false;
      s.paint();
    }
  };
  s.finish = (event) => {
    if (modalOpen() || s.finishing || s.savingEdit) return;
    confirmFinish(s, event?.currentTarget);
  };

  // ---- keys
  const onKey = (e) => {
    // ⌘↵ comes through main.js (finish below); the rest is ours.
    if (e.isComposing || e.target.closest?.("input, textarea, [contenteditable]") || modalOpen() || e.altKey || e.metaKey || e.ctrlKey) return;
    if (brief.el.classList.contains("open") && brief.toggle.getClientRects().length) {
      if (e.key === "Escape") {
        e.preventDefault();
        brief.setOpen(false);
        brief.toggle.focus();
      }
      return;
    }
    // Space folds the answers, but leaves a focused button, link or video and pages without a fold alone.
    if (e.key === "Enter" && e.target.closest?.("button, a, summary")) return;
    if (e.key === " ") {
      if (e.target.closest?.("button, a, video, audio, select, summary") || !frontFacets()) return;
      e.preventDefault();
      if (!e.repeat) s.toggleFacets();
      return;
    }
    const act = {
      ArrowLeft: () => s.answer("left"),
      ArrowRight: () => s.answer("right"),
      ArrowUp: () => s.answer("skip"),
      ArrowDown: () => s.openAsk({ keyboard: true }),
      Backspace: () => s.undo(),
      Escape: () => {
        const top = s.queue()[0]?.id;
        if (top === s.asking) return s.closeComposer("ask");
        if (top === s.writing) return s.closeComposer("own");
        if (s.editing) return s.closeEdit();
        s.finish();
      },
      Enter: () => (s.queue().length ? s.openOwn() : s.deck.done && s.finish()),
      "?": () => openSwipeHelp(),
    }[e.key];
    if (!act) return;
    e.preventDefault();
    if (!e.repeat) act();
  };
  document.addEventListener("keydown", onKey);

  function applyDeck(next, view, seq) {
    if (seq < deckSeq) return;
    deckSeq = seq;
    const a = s.answers();
    const shown = deckView.shown();
    const before = new Set(s.deck.cards.map((c) => c.id));
    const after = new Set(next.cards.map((c) => c.id));
    const added = next.cards.filter((c) => !before.has(c.id)).map((c) => c.id);
    const removed = [...before].filter((id) => !after.has(id) && !a[id]).length;
    s.deck = next;
    if (view) {
      s.server = { ...view, answers: s.server.answers };
      s.react.viewSig = staleSignatures(view.view, view.answers);
      confirmAnswers(view.answers, seq);
    }
    // Keep the card the user is reading in front across new batches.
    const queue = s.queue();
    if (shown && queue[0]?.id !== shown && queue.some((c) => c.id === shown)) s.pinned = shown;
    if (added.length || removed) announce(added, removed);
    s.paint();
  }

  s.paint();

  return {
    id: round.id,
    mode: "swipe",
    get spec() { return s.deck; },
    setDialog(next) {
      const had = new Set(s.dialog.filter((d) => d.reply).map((d) => d.id));
      s.dialog = next;
      const top = s.queue()[0];
      const newReplies = next.filter((d) => d.reply && !had.has(d.id));
      for (const d of newReplies) {
        if (d.qid !== top?.id) toast(t("toast.replied", s.byId().get(d.qid)?.title || d.qid));
      }
      s.paint({ newReplies: new Set(newReplies.map((d) => d.id)) });
    },
    setDeck: applyDeck,
    setListening(on) {
      s.listening = on;
      paintPresence();
      if (!s.queue().length) deckView.paint();
    },
    finish: s.finish,
    stop({ settled = false } = {}) {
      stopped = true;
      s.closeFinish?.();
      clearTimeout(deltaTimer);
      document.removeEventListener("keydown", onKey);
      document.removeEventListener("visibilitychange", readTick);
      if (settled) seen.drop();
      else seen.stop();
      document.body.classList.remove("swipe-mode");
      deckView.stop();
    },
  };
}

function openSwipeHelp() {
  const close = openModal(
    h(
      "div.help",
      {},
      h("h2.modal-title", {}, t("keys.title")),
      h("dl.keys", {}, SWIPE_KEYS.map(([k, d]) => [h("dt", {}, h("kbd", {}, k)), h("dd", {}, t(d))])),
      h("p.sw-help-touch", {}, t("sw.helpTouch")),
      h("div.modal-actions", {}, h("button.btn.primary", { type: "button", onclick: () => close() }, t("keys.ok"))),
    ),
  );
}
