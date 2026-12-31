// main.js — page bootstrap: picks the round to show, follows the daemon over
// SSE (new rounds arrive in this same tab), wires keys, theme, file drops and
// the review → submit flow. Swipe rounds mount their own screen (swipe.js).

import { play } from "./motion.js";
import { $, $$, icon, setLabel } from "./dom.js";
import { lang, t } from "./i18n.js";
import * as net from "./net.js";
import { answererName, cancelRound, download, getRound, getState, listen, offline, reopen } from "./net.js";
import { createStore } from "./store.js";
import { hideBar, mountRound } from "./round.js";
import { installIssues, updateIssues } from "./issues/index.js";
import { mountBrowse } from "./browse.js";
import { askAboutIssue } from "./round-thread.js";
import { mountSwipe } from "./swipe/index.js";
import { mountVisual } from "./visual/index.js";
import { mountReview } from "./review/index.js";
import { pasteLine, renderIdle, roundTabs, updatePresence } from "./header.js";
import { mountDone } from "./done.js";
import { createInbox, dismissRound, loadInbox, notifyNew } from "./inbox.js";
import { baseName, nextRound } from "./inbox-logic.js";
import { showStopped } from "./stopped.js";
import { renderJournal } from "./journal.js";
import { renderSettings } from "./settings.js";
import { bindKeys } from "./nav.js";
import { closeOverlays, confirmCancel, dismissRoundToast, openHelp, openReview, reviewKey, toast } from "./overlays.js";
import { isResolved, recommendedIds } from "./logic.js";
import { typeOf } from "./types/index.js";
import { badgeCount, registerShell, setBadge, wrongPort } from "./pwa.js";

// Answers, notes and flags of every round this page shows, saved one question at a time (store.js).
const store = createStore(net);

const app = {
  state: { rounds: [], history: [] },
  connected: false,
  view: "boot", // round | done | idle | journal
  round: null, // mounted round, see round.js
  opening: null, // the round request that can still replace the current page
  done: null, // { id, result } while the done screen is shown
  seen: new Set(),
  closing: null, // "failed" after a Close tab the browser refused, else null
  inbox: [], // the rail's rows, see inbox.js
  advance: null, // seconds until Done goes on to the next round, or null
  advanceAction: null, // "next" or "close" while the countdown runs
  advanceTimer: null,
  spec: null, // spec of the round on the done screen
  idleError: null, // why the idle screen shows, e.g. a round id that does not exist
};
let rail = null;
let settingsFrom = null;

// ---- theme (per-viewer convenience; storage may be unavailable)
const THEME_KEY = "decide-theme";
function loadTheme() {
  try {
    const t = localStorage.getItem(THEME_KEY);
    if (t === "light" || t === "dark") document.documentElement.dataset.theme = t;
  } catch {}
}
const isDark = () => {
  const t = document.documentElement.dataset.theme;
  return t ? t === "dark" : matchMedia("(prefers-color-scheme: dark)").matches;
};
function themeChoice() {
  return document.documentElement.dataset.theme || "system";
}
function setTheme(next) {
  try {
    if (next === "system") localStorage.removeItem(THEME_KEY);
    else localStorage.setItem(THEME_KEY, next);
  } catch {
    throw new Error(t("settings4.themeFailed"));
  }
  if (next === "system") delete document.documentElement.dataset.theme;
  else document.documentElement.dataset.theme = next;
  syncTheme();
}
function paintTheme() {
  for (const b of $$(".icon-btn.theme")) b.innerHTML = icon(isDark() ? "sun" : "moon");
}
function syncTheme(saved = true) {
  paintTheme();
  for (const glyph of $$(".icon-btn.theme svg")) {
    play(glyph, { transform: ["rotate(-38deg) scale(.7)", "none"], opacity: [.55, 1] });
  }
  $("[data-theme-form]")?.dispatchEvent(new CustomEvent("decide-theme", { detail: { choice: themeChoice(), saved } }));
}
function toggleTheme() {
  const next = isDark() ? "light" : "dark";
  try { setTheme(next); }
  catch (e) {
    // The top bar still switches the current page when browser storage is blocked.
    document.documentElement.dataset.theme = next;
    syncTheme(false);
    toast(e.message);
  }
}

function env() {
  return {
    pending: app.state.rounds,
    currentId: app.round?.id ?? app.done?.id,
    project: app.projectDir,
    history: app.state.history,
    connected: app.connected,
    delivery: app.done && deliveryOf(),
    closing: app.closing,
    idleError: app.view === "idle" ? app.idleError : null,
    closeTab,
    spec: app.spec,
    nextRound: app.view === "done" ? nextRound(app.inbox, app.done.id) : null,
    advance: app.advance,
    stay,
    inbox: { count: app.inbox.length, toggle: event => rail?.toggle(event.currentTarget) },
    copyNudge,
    help: openHelp,
    isDark,
    toggleTheme,
    themeChoice,
    setTheme,
    settings: offline ? null : openSettings,
    leaveSettings,
    switchTo: (id) => openRound(id),
    journal: offline ? null : () => (location.hash = "journal"),
    offline,
    download,
    reopen: () => app.done && (reopen(), openRound(app.done.id)),
    leaveJournal,
    finished: finishRound,
    go,
    submit: review,
    cancel,
    nextOpen,
    store,
  };
}

// ---- views
// An explicit screen keeps layout independent of descendant mutations
// while the browser replaces a whole round, menu or receipt.
function showView(view, screen = view) {
  app.opening = null;
  app.view = view;
  $("#main").dataset.screen = screen;
}

async function openRound(id) {
  const request = { id };
  app.opening = request;
  let data;
  try {
    data = await getRound(id);
  } catch {
    if (app.opening !== request) return;
    return showIdle(t("idle.badRound", id));
  }
  if (app.opening !== request) return;
  history.replaceState(null, "", `#r=${data.id}`);
  app.projectDir = data.project || app.projectDir;
  app.seen.add(data.id);
  dismissRoundToast(data.id);
  if (data.status === "pending") showRound(data);
  else showDone(data.id, data.result || { cancelled: true }, data.spec, data);
}

function showRound(data) {
  disarmAdvance();
  app.round?.stop();
  showView("round", data.spec.browse ? "browse" : data.mode || "questions");
  app.done = null;
  // The header draws the round's own buttons for the round being shown, before app.round names it.
  const e = { ...env(), currentId: data.id };
  installIssues({ id: data.id, spec: data.spec, ask: askAboutIssue, offline });
  const mount = data.spec.browse ? mountBrowse : { swipe: mountSwipe, review: mountReview, visual: mountVisual }[data.mode] || mountRound;
  app.round = mount(data, e);
  app.round.issueSeq = data.seq || 0;
  if (app.round.setView) app.round.viewSeq = data.seq || 0;
  syncRail();
  // Fade content only on navigation. No transforms on ancestors of fixed bars.
  play($("#main"), { opacity: [.62, 1] }, { duration: 180 });
}

// The state stream and the submit response can each deliver the receipt.
// The later one must leave the reader where they went after the first.
function currentRound(id) {
  return app.round?.id === id && (!app.opening || app.opening.id === id);
}

function finishRound(id, result) {
  if (currentRound(id)) showDone(id, result);
}

function showDone(id, result, spec = null, delivery = null) {
  const justFinished = app.round?.id === id;
  const same = app.done?.id === id;
  app.spec = spec || app.round?.spec || (same ? app.spec : null);
  if (!same) {
    disarmAdvance();
    app.closing = null;
    app.done = { id, justFinished };
  }
  // only the round being settled drops its queue: another pending round still reports what was seen
  app.round?.stop({ settled: app.round.id === id });
  app.round = null;
  showView("done");
  saveDelivery(app.done, delivery || app.state.history.find(entry => entry.id === id));
  app.done.result = result;
  if (!same) {
    installIssues({ id, spec: app.spec || {}, offline: true });
    hideBar();
  }
  armAdvance();
  if (!same) window.scrollTo({ top: 0, behavior: "instant" });
  syncRail();
}

// ---- after Done, leave time to read the result or stay on the page
const deliveryOf = () => app.done?.delivery || { delivered: false };
const ADVANCE_SEC = 6;
const CLOSE_SEC = 10;

function saveDelivery(done, fresh) {
  if (!fresh) return;
  const previous = done.delivery;
  const report = fresh.report;
  const priorReport = previous?.report;
  const newer = !priorReport?.at || !report?.at || report.at >= priorReport.at;
  done.delivery = {
    delivered: Boolean(fresh.delivered || previous?.delivered),
    listening: fresh.listening,
    report: report && newer ? report : priorReport,
    canSaveAdr: fresh.canSaveAdr ?? previous?.canSaveAdr,
  };
}

function refreshDoneDelivery(state) {
  const done = app.done;
  const entry = state.history.find(item => item.id === done.id);
  saveDelivery(done, entry);
  armAdvance();
  // An answer in another tab can replace one of this receipt's decisions.
  // Refresh once per new decision. Ordinary delivery events stay local.
  const latest = state.history.find(item => item.id !== done.id && item.status === "answered" && (!item.project || item.project === app.projectDir))?.id;
  const changed = latest && latest !== done.lastChecked && done.screen?.canSaveAdr;
  if ((!entry || changed) && !offline && !done.result.cancelled && !done.result.dismissed) {
    getRound(done.id).then(fresh => {
      if (app.state !== state || app.done !== done) return;
      done.lastChecked = latest;
      saveDelivery(done, fresh);
      armAdvance();
    }).catch(() => {});
  }
}

function advanceAction() {
  if (offline || !app.connected || !app.done || app.done.stay) return null;
  const { id, result, justFinished } = app.done;
  const delivered = deliveryOf().delivered;
  if (!result?.cancelled && !result?.dismissed && !delivered) return null;
  if (nextRound(app.inbox, id)) return "next";
  if (justFinished && !nextRound(app.state.rounds, id)) return "close";
  return null;
}

function armAdvance() {
  if (!app.done) return;
  const action = advanceAction();
  if (app.advanceAction !== action) {
    disarmAdvance();
    app.advanceAction = action;
    if (action) {
      app.advance = action === "close" ? CLOSE_SEC : ADVANCE_SEC;
      app.advanceTimer = setInterval(() => {
        if (advanceAction() !== action) return armAdvance();
        app.advance -= 1;
        if (app.advance > 0) return renderDoneView();
        if (action === "close") return closeTab();
        stay();
        openRound(nextRound(app.inbox, app.done.id).id);
      }, 1000);
    }
  }
  renderDoneView();
}

function disarmAdvance() {
  clearInterval(app.advanceTimer);
  app.advanceTimer = null;
  app.advanceAction = null;
  app.advance = null;
}

function stay() {
  if (!app.done || app.done.stay) return;
  app.done.stay = true;
  if (app.advanceAction) armAdvance();
}

function bindDoneReading() {
  const stayOnInteraction = ({ target }) => {
    if (app.done && target instanceof Element &&
        target.closest(".done-view, #rail, #overlay, dialog.issue-dialog") && !target.closest("[data-done-stay]")) stay();
  };
  document.addEventListener("pointerdown", stayOnInteraction, true);
  document.addEventListener("focusin", stayOnInteraction, true);
  document.addEventListener("wheel", stayOnInteraction, { capture: true, passive: true });
  document.addEventListener("touchmove", stayOnInteraction, { capture: true, passive: true });
  window.addEventListener("scroll", () => { if (window.scrollY) stay(); }, { passive: true });
}

function closeTab() {
  const done = app.done;
  stay();
  window.close();
  setTimeout(() => {
    if (app.done !== done) return;
    app.closing = "failed";
    renderDoneView();
  }, 400);
}

function copyNudge() {
  const line = pasteLine(app.done?.id || "");
  navigator.clipboard
    .writeText(line)
    .then(() => toast(t("done.copied")))
    .catch(() => toast(line));
}

function showIdle(message) {
  disarmAdvance();
  app.round?.stop();
  app.round = null;
  installIssues();
  showView("idle");
  app.done = null;
  hideBar();
  $("#main").replaceChildren(renderIdle(((app.idleError = message || null), env())));
  document.title = "decide";
  syncRail();
  if (message) toast(message);
}

function showJournal() {
  if (app.round) app.journalFrom = app.round.id;
  disarmAdvance();
  app.round?.stop();
  app.round = null;
  installIssues();
  showView("journal");
  app.done = null;
  hideBar();
  $("#main").replaceChildren(renderJournal(env()));
  play($("#main"), { opacity: [.62, 1] }, { duration: 180 });
  document.title = `${t("journalPage.title")} — decide`;
  window.scrollTo({ top: 0 });
  syncRail();
}

function rememberSettingsFrom() {
  if (app.view === "settings" || app.view === "boot") return;
  const id = app.round?.id || app.done?.id;
  settingsFrom = { hash: id ? `#r=${id}` : app.view === "journal" ? "#journal" : "", scroll: window.scrollY };
}
function openSettings() {
  if (app.view === "settings") return;
  rememberSettingsFrom();
  location.hash = "settings";
}
async function leaveSettings() {
  net.holdReload("view", () => false);
  const back = settingsFrom || { hash: "", scroll: 0 };
  settingsFrom = null;
  history.replaceState(null, "", location.pathname + location.search + back.hash);
  if (back.hash === "#journal") showJournal();
  else if (back.hash.startsWith("#r=")) await openRound(back.hash.slice(3));
  else showIdle();
  requestAnimationFrame(() => requestAnimationFrame(() => window.scrollTo({ top: back.scroll, behavior: "instant" })));
}
function showSettings() {
  rememberSettingsFrom();
  disarmAdvance();
  app.round?.stop();
  app.round = null;
  installIssues();
  showView("settings");
  app.done = null;
  hideBar();
  $("#main").replaceChildren(renderSettings(env()));
  play($("#main"), { opacity: [.62, 1] }, { duration: 180 });
  document.title = `${t("settings.title")} — decide`;
  window.scrollTo({ top: 0 });
  syncRail();
}

function leaveJournal() {
  const back = app.state.rounds.find((r) => r.id === app.journalFrom) || app.state.rounds.at(-1);
  if (back) return openRound(back.id);
  history.replaceState(null, "", location.pathname + location.search);
  showIdle();
}

function refreshTabs() {
  if (app.round?.mode === "browse") return;
  const old = $(".round-tabs");
  const fresh = roundTabs(env());
  if (old && fresh) old.replaceWith(fresh);
  else if (old) old.remove();
  else if (fresh) $(".top .eyebrow")?.after(fresh);
}

// ---- the rail (inbox.js)
let railTimer = null;
function ensureRail() {
  if (rail || offline) return;
  rail = createInbox({
    open: (id) => {
      closeRail();
      if (id !== app.round?.id) openRound(id);
    },
    dismiss: (id) =>
      dismissRound(id)
        .then(() => refreshInbox())
        .catch(() => toast(t("inbox.dismissFailed"))),
    askNotify: () => Notification.requestPermission().then(() => rail.repaint()),
    close: closeRail,
  });
  const scrim = Object.assign(document.createElement("div"), { className: "rail-scrim", onclick: closeRail });
  $(".layout").prepend(rail.el);
  document.body.append(scrim);
}

const closeRail = () => rail?.close();

function syncRail() {
  if (offline) return;
  ensureRail();
  rail.setReview(app.view === "settings" || ["review", "visual", "browse"].includes(app.round?.mode));
  rail.set(app.inbox, app.round?.id ?? app.done?.id ?? null);
  // The header's "Rounds · n" button, where the rail is a drawer.
  for (const b of $$(".inbox-btn")) {
    setLabel($(".inbox-label", b), t("inbox.button", app.inbox.length));
    setLabel($(".inbox-number", b), app.inbox.length);
    b.hidden = app.inbox.length < 2;
    b.closest(".eyebrow")?.classList.toggle("with-rounds", !b.hidden);
  }
}

// Called on every state or inbox event: one fetch after a short pause, however many events came.
function refreshInbox() {
  if (offline) return Promise.resolve();
  clearTimeout(railTimer);
  return new Promise((resolve) => {
    railTimer = setTimeout(async () => {
      const rows = await loadInbox(app.state);
      if (rows) {
        app.inbox = rows;
        setBadge(badgeCount(rows, app.state));
        syncRail();
        if (app.view === "done") armAdvance();
      }
      resolve();
    }, 80);
  });
}

// ---- daemon push
const rowOf = (r) => ({ id: r.id, title: r.title, projectName: baseName(r.project) });

function onState(st) {
  app.state = st;
  const fresh = st.rounds.filter((r) => !app.seen.has(r.id));
  fresh.forEach((r) => app.seen.add(r.id));
  refreshInbox();
  const announce = () => {
    for (const r of fresh) {
      toast(t("toast.newRound", r.title), r.id);
      notifyNew(rowOf(r));
    }
  };
  if (app.view === "round") {
    const current = st.rounds.find((r) => r.id === app.round.id);
    if (!current) {
      if (!app.opening) return openRound(app.round.id);
      return;
    }
    if (app.round.setListening) app.round.setListening(current.listening !== false);
    else updatePresence(current.listening !== false);
    refreshTabs();
    return announce();
  }
  // Sitting on the inbox (nothing open): the new round opens here. Elsewhere it joins the rail.
  if (fresh.length && (app.view === "idle" || app.view === "boot")) return openRound((fresh.find(r => r.blockedStep) || fresh.at(-1)).id);
  announce();
  if (app.view === "done") return refreshDoneDelivery(st);
  rerenderStatic();
}

function onDialog(d) {
  if (app.view === "round" && app.round.id === d.round) app.round.setDialog(d.dialog, d.seq);
}

// Only repaint the issue surfaces. Other controls can have unsaved user input.
function receiveIssues(id, issues, seq) {
  const r = app.round;
  if (app.view !== "round" || r?.id !== id || !issues || seq <= r.issueSeq) return;
  r.issueSeq = seq;
  r.spec.issues = issues;
  updateIssues(issues);
}

function receiveView(id, view, seq) {
  const round = app.round;
  if (!round?.setView || round.id !== id || view === undefined || !(seq > round.viewSeq)) return;
  round.viewSeq = seq;
  round.setView(view);
}

async function refreshRound(round) {
  try {
    const fresh = await (round.setView ? store.refresh(round.id) : getRound(round.id));
    if (!fresh || app.round !== round) return;
    receiveIssues(fresh.id, fresh.spec.issues, fresh.seq);
    receiveView(fresh.id, fresh.view, fresh.seq);
  } catch { /* The next connection will retry. */ }
}

function onDeck(d) {
  if (app.view === "round" && app.round.id === d.round && app.round.mode === "swipe") app.round.setDeck(d.deck, d.swipe, d.seq);
}

function onStatus(ok) {
  if (app.connected === ok) return;
  app.connected = ok;
  document.body.classList.toggle("offline", !ok);
  showStopped(!ok, app.state);
  if (app.view === "done") return armAdvance();
  rerenderStatic();
}

function renderDoneView() {
  const done = app.done;
  const current = env();
  if (!done.screen) {
    done.screen = mountDone(done.result, current);
    $("#main").replaceChildren(done.screen.el);
  }
  done.screen.update(current);
  const title = done.result?.cancelled ? "title.cancelled" : offline ? "title.file" : current.delivery.delivered ? "title.sent" : "title.saved";
  const text = `${t(title)} — decide`;
  if (document.title !== text) document.title = text;
}

function rerenderStatic() {
  if (app.view === "idle") $("#main").replaceChildren(renderIdle(env()));
}

// ---- review, submit, cancel
function review() {
  if (app.view !== "round" || app.round.sending) return;
  // A swipe deck and a code review have their own way to end.
  if (app.round.finish) return app.round.finish();
  if (app.round.focusPendingEdit?.()) return;
  // An answer marked "check" must be kept or answered again before the round can go.
  const unchecked = app.round.toCheck?.() || [];
  if (unchecked.length) {
    toast(t("check.refuse", unchecked.length));
    return app.round.openCheck();
  }
  const open = $("#overlay:not([inert]) .review .btn.primary");
  if (open) return open.click();
  showAnswerReview(app.round);
}

function showAnswerReview(r, name) {
  openReview({ plan: r.plan, comment: r.comment().trim(), onSend: send, onJump: go, askName: offline ? { value: name ?? answererName() } : null });
}

async function send(fill, name, reviewed) {
  const r = app.round;
  if (!r || r.sending) return;
  r.sending = true;
  try {
    // A flag or an answer still on its way lands first: the server adds the flags to the answers it sends.
    await store.flush();
    if (r !== app.round) return;
    if (r.toCheck().length) return r.openCheck();
    const latest = r.plan(fill);
    // Another tab or a patch can change the branch while the dialog is open.
    if (latest.open.some(q => q.mine && !q.optional) || reviewKey(latest, r.comment().trim()) !== reviewed) return showAnswerReview(r, name);
    const res = await r.submit({ ...r.payload(latest.answers), ...(offline ? { name } : {}) });
    if (r === app.round) finishRound(r.id, res.result);
  } catch (e) {
    if (r !== app.round || !currentRound(r.id)) return;
    if (e.status === 409) openRound(r.id);
    else toast(t("toast.sendFailed"));
  } finally {
    r.sending = false;
  }
}

function cancel() {
  if (app.view !== "round") return;
  const { id } = app.round;
  confirmCancel(async () => {
    try {
      const res = await cancelRound(id);
      finishRound(id, res.result || { cancelled: true });
    } catch (e) {
      if (!currentRound(id)) return;
      if (e.status === 409) openRound(id);
      else toast(t("toast.cancelFailed"));
    }
  });
}

// ---- navigation between questions
const reduced = matchMedia("(prefers-reduced-motion: reduce)");
const visibleIds = () => (app.round ? app.round.spec.questions.filter((q) => !app.round.card(q.id)?.hidden && !app.round.card(q.id)?.classList.contains("st-ghost")).map((q) => q.id) : []);

function go(qid) {
  const c = app.round?.card(qid);
  if (!c || c.hidden) return;
  c.scrollIntoView({ behavior: reduced.matches ? "auto" : "smooth", block: "start" });
  c.focus({ preventScroll: true });
  app.round.setCurrent(qid);
  c.classList.remove("flash");
  void c.offsetWidth;
  c.classList.add("flash");
}

// A swipe deck and a code review draw their own screen: the question shortcuts are not theirs.
const swiping = () => ["swipe", "review", "visual", "browse"].includes(app.round?.mode);

function step(delta) {
  if (app.round?.step) return app.round.step(delta); // a review walks its chapters
  if (swiping()) return;
  const ids = visibleIds();
  if (!ids.length) return;
  const i = ids.indexOf(app.round.current());
  go(ids[i < 0 ? 0 : Math.max(0, Math.min(ids.length - 1, i + delta))]);
}

function nextOpen() {
  const r = app.round;
  if (!r || swiping()) return;
  const ids = visibleIds();
  const i = ids.indexOf(r.current());
  const next = [...ids.slice(i + 1), ...ids.slice(0, i + 1)].find((id) => !isResolved(r.question(id), r.answers[id]));
  if (next) go(next);
  else toast(t("toast.allDone"));
}

function currentQuestion() {
  const r = app.round;
  const qid = r && (visibleIds().includes(r.current()) ? r.current() : visibleIds()[0]);
  return qid ? r.question(qid) : null;
}

function act(kind) {
  if (kind === "rec" && app.round?.toggleRead) return app.round.toggleRead(); // R in a review: the chapter is read
  if (swiping()) return;
  const q = currentQuestion();
  if (!q) return;
  const { ctx } = app.round;
  if (kind === "note") return ctx.openNote(q.id);
  if (kind === "delegate" && q.mine) return toast(t("toast.mine"));
  if (kind !== "rec") return ctx.toggleFlag(q.id, kind);
  if (recommendedIds(q).length || q.type === "rank") ctx.applyRecommended(q.id);
  else toast(t("toast.noRec"));
}

function pick(n) {
  if (swiping()) return;
  const q = currentQuestion();
  if (!q) return;
  // With nothing current yet, the first card is the one being answered; remember it so J moves on from it.
  if (!app.round.current()) app.round.setCurrent(q.id);
  typeOf(q).keys?.pick(q, n, app.round.ctx);
}

// ---- files dropped anywhere: onto a card → that question, elsewhere → comment
function bindDrop() {
  let target = null;
  const hasFiles = (e) => [...(e.dataTransfer?.types || [])].includes("Files");
  const mark = (el) => {
    if (target === el) return;
    target?.classList.remove("drop-target");
    target = el;
    target?.classList.add("drop-target");
  };
  document.addEventListener("dragover", (e) => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    if (app.view === "round" && !swiping()) mark(e.target.closest?.(".card") || $("#final"));
  });
  document.addEventListener("dragleave", (e) => {
    if (!e.relatedTarget) mark(null);
  });
  document.addEventListener("drop", (e) => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    mark(null);
    if (app.view !== "round" || swiping()) return;
    const qid = e.target.closest?.(".card")?.dataset.qid || null;
    [...e.dataTransfer.files].forEach((f) => app.round.ctx.attach(qid, f));
  });
}

// A click into a live mockup moves focus into its frame, and keys pressed there never reach this
// page: the swipe arrows and the question shortcuts stop. The first pointer move back on the page
// returns focus to the card around the frame.
function bindFrameFocus() {
  window.addEventListener("blur", () =>
    setTimeout(() => {
      const frame = document.activeElement;
      if (frame?.tagName !== "IFRAME") return;
      const back = () => {
        if (document.activeElement !== frame) return;
        const card = frame.closest(".sw-card, .card");
        if (card) card.focus({ preventScroll: true });
        else frame.blur();
      };
      document.addEventListener("pointermove", back, { once: true });
    }),
  );
}

// ---- skip link: first stop in the tab order
function skipLink() {
  const main = $("#main");
  const a = document.createElement("a");
  a.className = "skip-link";
  a.href = "#main";
  a.textContent = t("a11y.skip");
  a.addEventListener("click", (e) => {
    e.preventDefault();
    // Give the skip link a target only while it needs one. In WebKit a
    // permanently focusable main can scroll on a button's mousedown.
    main.tabIndex = -1;
    main.addEventListener("blur", () => main.removeAttribute("tabindex"), { once: true });
    main.focus({ preventScroll: true });
    main.scrollIntoView({ behavior: "instant" });
  });
  document.body.prepend(a);
}

async function boot() {
  if (!offline) net.takeFileKeys();
  document.documentElement.lang = lang;
  skipLink();
  $("#toc").setAttribute("aria-label", t("toc"));
  $(".boot").textContent = t("boot");
  loadTheme();
  window.addEventListener("storage", (e) => {
    if (e.key !== THEME_KEY && e.key !== null) return;
    delete document.documentElement.dataset.theme;
    loadTheme();
    syncTheme();
  });
  matchMedia("(prefers-color-scheme: dark)").addEventListener("change", paintTheme);
  bindKeys({ find: () => app.round?.find?.(), canFind: () => Boolean(app.round?.find), submit: review, step: (d) => app.round && step(d), nextOpen, act, help: () => (app.round?.help ? app.round.help() : swiping() || openHelp()), pick });
  bindDoneReading();
  bindDrop();
  bindFrameFocus();
  try {
    app.state = await getState();
    app.connected = true;
  } catch {
    showIdle();
    showStopped(true, app.state);
  }
  app.state.rounds.forEach((r) => app.seen.add(r.id));
  if (app.connected && !offline) app.inbox = (await loadInbox(app.state)) || [];
  window.addEventListener("hashchange", () => {
    if (!offline) net.takeFileKeys();
    if (location.hash === "#journal") return app.view !== "journal" && (closeOverlays(), showJournal());
    if (location.hash === "#settings") return app.view !== "settings" && (closeOverlays(), showSettings());
    if (!location.hash && app.view === "settings") { settingsFrom = null; return showIdle(); }
    const id = new URLSearchParams(location.hash.slice(1)).get("r");
    if (id && id !== app.round?.id && id !== app.done?.id) {
      closeOverlays();
      openRound(id);
    }
  });
  const id = new URLSearchParams(location.hash.slice(1)).get("r");
  if (location.hash === "#journal") showJournal();
  else if (location.hash === "#settings") showSettings();
  else if (id) await openRound(id);
  else if (app.state.rounds.length) await openRound((app.state.rounds.find(r => r.blockedStep) || app.state.rounds.at(-1)).id);
  else if (app.view === "boot") showIdle();
  const es = listen(onState, onStatus, onDialog, onDeck, app.round?.setView && app.round.id);
  net.onEvent("subscribe", ({ id, seq }) => {
    const round = app.round;
    if (round?.id === id && seq > round.viewSeq) refreshRound(round);
  });
  net.onEvent("reconnect", () => { if (app.round) refreshRound(app.round); });
  net.onEvent("round", (d) => {
    if (d?.patch?.issues) receiveIssues(d.round, d.patch.issues, d.seq);
    if (d?.patch?.view !== undefined) receiveView(d.round, d.patch.view, d.seq);
    if (d?.patch?.visual && app.round?.id === d.round) app.round.setVisual?.(d.patch.visual, d.seq);
    // A code review: a comment or a read mark saved (here or in another tab).
    if (d?.patch?.review && app.view === "round" && app.round?.id === d.round) app.round.setReview?.(d.patch.review, d.seq);
  });
  es.addEventListener?.("inbox", refreshInbox);
  syncRail();
  registerShell(); // installable page: offline shell, app badge, fallback-port note
  setBadge(badgeCount(app.inbox, app.state));
}

boot();
