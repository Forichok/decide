import { checkReport, markInfo } from "./recheck.js";
import { liveTaskFlow, outdatedVerdictNotice } from "../task-flow.js";
import { issueCards } from "../issues/index.js";
import { $, h, icon, iconEl } from "../dom.js";
import { shortcut, t } from "../i18n.js";
import { eyebrow, roundTabs } from "../header.js";
import { getRound, holdReload, onEvent, sendMessage, submitRound, visualAction } from "../net.js";
import { toast, modalOpen, openModal } from "../overlays.js";
import { play } from "../motion.js";
import { hideBar } from "../round.js";
import { captureLabel, evidenceViewer, marker, themeName } from "./evidence.js";
import { visualChoice } from "./choice.js";
import { seconds } from "./playback.js";
import { defaultImageLayout } from "./preference.js";

const word = key => t("va." + key);
const decisionLabels = { accept: "va.acceptTask", reject: "va.rejectTask", conditional: "quick.yes", later: "quick.later" };
const button = (key, fn, primary = false) => h("button.btn", { class: primary ? "primary" : "", type: "button", onclick: fn }, word(key));
const hasGap = task => !task.manualOnly && Boolean(task.gap || !task.evidence.length || task.evidence.some(e => !e.before || !e.after));
function sceneLink(value) {
  if (!value) return null;
  try {
    const url = new URL(value, location.href);
    if (["http:", "https:"].includes(url.protocol)) return url.href;
  } catch {}
  return null;
}
function anchorFrame(source, mark, title) {
  if (!source) return h("p.va-empty", {}, word("noCapture"));
  const timed = mark?.time != null;
  const src = timed ? source.video : source.image;
  if (!src) return h("p.va-empty", {}, word("noCapture"));
  const frame = timed ? h("video", { src, preload: "auto", controls: true, playsinline: true,
    onloadedmetadata: e => { e.currentTarget.currentTime = mark.time; } }) : h("img", { src, alt: title });
  return h("figure.va-recheck-frame", {}, h("figcaption", {}, title,
    timed && h("small", {}, seconds(mark.time))), h("div.va-plane", {}, frame, !timed && mark?.x != null && marker(mark, "•")));
}
function taskEvidence(task, range, save, remember, initial) {
  const views = task.evidence.map(e => evidenceViewer(task, e, range, save, remember));
  let selected = Math.max(0, task.evidence.findIndex(e => e.id === initial));
  const picker = views.length > 1 && visualChoice(word("capture"), task.evidence.map((e, i) =>
    [String(i), captureLabel(e)]), value => {
      views[selected].stop();
      views[selected].el.hidden = true;
      selected = Number(value);
      views[selected].el.hidden = false;
    }, "va-picker", String(selected));
  views.forEach((view, i) => { view.el.hidden = i !== selected; });
  return {
    el: views.length ? h("div.va-gallery", {}, picker, views.map(view => view.el)) : null,
    current: () => views[selected],
    setMarks(marks) { for (const view of views) view.setMarks(marks); },
    stop() { for (const view of views) view.stop(); }
  };
}
function recheck(reply, tasks, save, renderers) {
  const old = reply.original;
  const task = tasks.find(task => task.id === reply.task);
  const evidence = task?.evidence.find(row => row.id === reply.evidence);
  const side = reply.side || old.side || "after";
  const anchor = reply.time != null || reply.x != null ? reply : old;
  const fixed = button("fixed", () => save({ op: "resolve", ref: reply.ref, value: "fixed" }));
  fixed.disabled = ["deferred", "open"].includes(reply.status) || Boolean((reply.recheck || old.recheck) && reply.recheck?.verdict !== "pass");
  const open = button("stillOpen", () => save({ op: "resolve", ref: reply.ref, value: "open" }));
  renderers?.push(state => {
    for (const [b, value] of [[fixed, "fixed"], [open, "open"]]) b.setAttribute("aria-pressed", String(state.resolutions[reply.ref] === value));
  });
  return h("article.va-recheck", {}, h("h3", {}, old.text),
    h("p.va-meta", {}, [old.label, old.viewport, themeName(old.theme), word(old.side || "after"), old.revision?.slice(0, 8)].filter(Boolean).join(" · ")),
    h("div.va-recheck-pair", {}, anchorFrame(old, old, word("original")),
      evidence ? anchorFrame(evidence[side], anchor, word("replacement")) : h("p.va-empty", {}, word("noReplacement"))),
    markInfo(old), h("p", {}, h("strong", {}, word("response") + " · "), reply.text),
    reply.status && h("p.va-meta", {}, t("va.retry." + reply.status)), checkReport(reply.recheck),
    save && h("div.va-buttons", {}, fixed, open));
}

export function mountVisual(round, env) {
  const spec = round.spec;
  let state = round.visual, seq = round.seq || 0, active = true, sending = false;
  const renderers = [], viewers = [], pending = new Set();
  const error = h("p.va-error", { role: "alert" });
  const draftKey = "decide.visual.pin." + round.id;
  const placeKey = "decide.visual.place." + round.id;
  let draft;
  try { draft = JSON.parse(sessionStorage.getItem(draftKey)); } catch {}
  // A slow save can complete after the reader starts a second remark.
  let draftOwner;
  function remember(value, owner) {
    if (!active || (!value && owner !== draftOwner)) return;
    draftOwner = value ? owner : null;
    try {
      if (value) sessionStorage.setItem(draftKey, JSON.stringify(value));
      else sessionStorage.removeItem(draftKey);
    } catch {}
  }
  function setVisual(next, n) {
    if (!active || !next || (n != null && (n < seq || (n === seq && next !== state)))) return;
    state = next; if (n != null) seq = n;
    flow.setEvidence({ visual: state });
    for (const paint of renderers) paint(state);
  }
  async function save(body) {
    const job = visualAction(round.id, body);
    pending.add(job);
    try {
      const result = await job;
      setVisual(result.visual, result.seq);
      return true;
    } catch (err) { if (active) { toast(err.message); setVisual(state, seq); } return false; }
    finally { pending.delete(job); }
  }
  const toggle = (task, op, key) => {
    const selected = s => Boolean((op === "check" ? s.checks : s.gaps)[task.id]);
    const control = h("button.opt.va-toggle", { type: "button", onclick: async () => {
      control.disabled = true;
      await save({ op, task: task.id, value: !selected(state) });
      control.disabled = false;
    } }, h("span.mark", { html: icon("check") }), h("span.opt-label", {}, word(key)));
    renderers.push(s => {
      const on = selected(s);
      control.classList.toggle("sel", on);
      control.setAttribute("aria-pressed", String(on));
    });
    return control;
  };
  function requestCapture(task) {
    const id = "visual-capture-" + spec.tasks.indexOf(task);
    const text = (word("requestText") + " " + task.title + ". " + (task.gap || "")).slice(0, 4000);
    const request = h("button.btn.va-request", { type: "button", onclick: async () => {
      request.disabled = true;
      try {
        await sendMessage(round.id, { id, text });
        request.textContent = word("requested");
      } catch (err) { toast(err.message); request.disabled = false; }
    } }, word("request"));
    if (round.thread?.some(m => m.id === id && m.from === "user")) {
      request.textContent = word("requested"); request.disabled = true;
    }
    return request;
  }
  function taskDecisions(task) {
    const controls = new Map();
    const condition = h("p.quick-state", { hidden: true });
    let painted = false;
    const row = h("div.va-decisions", { role: "group", "aria-label": task.title });
    const current = () => state.taskDecisions?.[task.id];
    async function record(value, note) {
      for (const b of controls.values()) b.disabled = true;
      try { return await save({ op: "decision", task: task.id, value, note }); }
      finally { for (const b of controls.values()) b.disabled = false; }
    }
    function choose(choice) {
      const same = current()?.choice === choice;
      if (choice === "accept" || choice === "reject") return record(same ? null : choice);
      const prompt = t(choice === "conditional" ? "quick.yesHint" : "quick.laterHint");
      const field = h("textarea.note", { rows: 3, maxlength: 4000, id: "va-condition", "data-autofocus": true });
      const owner = {};
      const original = same ? current().note : "";
      field.value = draft?.task === task.id && draft.choice === choice ? draft.text : original;
      const submit = h("button.btn.primary", { type: "submit" }, t("quick.save"));
      const sync = () => { submit.disabled = !field.value.trim(); };
      field.oninput = () => {
        sync();
        remember(field.value !== original ? { task: task.id, choice, text: field.value } : null, owner);
      };
      field.onkeydown = e => {
        if ((e.ctrlKey || e.metaKey) && e.key === "Enter" && !e.isComposing) {
          e.preventDefault(); e.stopPropagation(); submit.click();
        }
      };
      sync();
      const clear = same && h("button.chip", { type: "button", onclick: () => commit(null) }, t("quick.undo"));
      const form = h("form.va-compose", { onsubmit: e => { e.preventDefault(); if (!submit.disabled) commit(choice); } },
        h("h2.modal-title", {}, t(decisionLabels[choice])), h("label.va-label", { for: "va-condition" }, prompt), field,
        h("div.modal-actions", {}, clear, button("cancel", () => close()), submit));
      if (field.value !== original) field.oninput();
      const close = openModal(form, { onClose() { if (!field.readOnly) remember(null, owner); } });
      async function commit(value) {
        if (field.readOnly) return;
        field.readOnly = submit.disabled = true;
        if (clear) clear.disabled = true;
        if (await record(value, field.value.trim())) {
          remember(null, owner);
          if (form.isConnected) close();
        }
        else { field.readOnly = false; sync(); if (clear) clear.disabled = false; }
      }
    }
    for (const [choice, key] of Object.entries(decisionLabels)) {
      const keycap = String(controls.size + 1);
      const b = h("button.btn", { type: "button", onclick: () => choose(choice), "aria-keyshortcuts": keycap, dataset: { choice } },
        h("kbd", { "aria-hidden": "true" }, keycap), t(key));
      controls.set(choice, b);
      row.append(b);
    }
    renderers.push(s => {
      const decision = s.taskDecisions?.[task.id];
      for (const [choice, b] of controls) {
        const on = decision?.choice === choice;
        b.classList.toggle("sel", on);
        b.setAttribute("aria-pressed", String(on));
      }
      const note = decision?.note || "";
      const changed = condition.textContent !== note;
      if (changed) condition.textContent = note;
      condition.hidden = !condition.textContent;
      if (painted && changed && note) play(condition, [{ opacity: .48 }, { opacity: 1 }], { duration: 180 });
      painted = true;
    });
    return { row, condition };
  }
  function taskCard(task, index) {
    const url = sceneLink(task.scene);
    const gallery = viewers[index] = taskEvidence(task, spec.range, save, remember, draft?.task === task.id ? draft.evidence : null);
    const { row, condition } = taskDecisions(task);
    const steps = h("details.va-try", { open: task.manualOnly || hasGap(task) }, h("summary", {}, word("try")),
      h("ol", {}, task.steps.map(step => h("li", {}, step))),
      h("p", {}, h("b", {}, word("expected") + " · "), task.expected),
      h("div.opts.confirm.va-task-actions", {}, url ? h("a.chip", { href: url, target: "_blank", rel: "noopener noreferrer" }, word("openScene")) :
        !task.evidence.length && h("span.va-meta", {}, word("sceneAbsent")), toggle(task, "check", "checked")));
    renderers.push(s => {
      gallery.setMarks(s.marks);
      steps.classList.toggle("checked", !!s.checks[task.id]);
    });
    return h("article.va-task", { dataset: { task: task.id } }, h("h2", { tabindex: "-1" }, task.title),
      issueCards(task, { criteria: true }),
      h("details.va-change", { open: !task.evidence.length },
        h("summary", {}, task.afterText, iconEl("chevron")), h("p", {}, h("b", {}, word("before") + " · "), task.beforeText)),
      gallery.el,
      hasGap(task) && h("aside.va-gap", {}, h("h3", {}, word("gap")), h("p", {}, task.gap || word("noCapture")),
        h("div.opts.confirm.va-task-actions", {}, requestCapture(task), toggle(task, "gap", "acceptGap"))),
      steps, condition, row);
  }
  const note = h("textarea.note", { rows: 2, maxlength: 4000, id: "va-note" });
  const storageKey = "decide.visual.note." + round.id;
  try { note.value = sessionStorage.getItem(storageKey) || ""; } catch {}
  note.oninput = () => { try { sessionStorage.setItem(storageKey, note.value); } catch {} };
  async function submit(verdict) {
    if (sending || (verdict === "approve" && approve.disabled)) return;
    sending = true;
    syncApproval();
    error.textContent = "";
    try {
      await Promise.all([...pending]);
      if (verdict === "approve" && flow.outdated) return;
      const result = await submitRound(round.id, { verdict, ...(note.value.trim() && { note: note.value.trim() }) });
      try { for (const key of [storageKey, draftKey, placeKey]) sessionStorage.removeItem(key); } catch {}
      if (active) env.finished(round.id, result.result);
    } catch (err) {
      if (err.status === 409 && verdict === "approve" && spec.outcomes?.length) await refresh();
      if (active && !(err.status === 409 && verdict === "approve" && flow.outdated)) error.textContent = err.message;
    } finally { sending = false; if (active) syncApproval(); }
  }
  const approve = button("approve", () => submit("approve"), true);
  const back = button("return", () => submit("return"));
  const changed = outdatedVerdictNotice(true);
  let blockedByTasks = false;
  function syncApproval() {
    const focused = document.activeElement === approve;
    changed.hidden = !flow.outdated;
    approve.disabled = sending || blockedByTasks || flow.outdated;
    back.disabled = sending;
    if (focused && flow.outdated && !sending) back.focus({ preventScroll: true });
  }
  // What stands between the reader and an approval, by name: each line leads to its task.
  const outstanding = h("ul.va-outstanding");
  const rechecks = spec.replies?.length || spec.previousNote ? h("section.va-replies", {}, h("h2", { tabindex: "-1" }, word("recheck")),
    spec.previousNote && h("p", {}, h("b", {}, word("previousNote") + " · "), spec.previousNote),
    (spec.replies || []).map(r => recheck(r, spec.tasks, save, renderers))) : null;
  const first = rechecks ? -1 : 0;
  let index = first;
  const end = spec.tasks.length;
  const cards = [];
  const count = h("span");
  const progress = h("span.va-progress");
  const issues = h("span.va-issues", {}, iconEl("alert"));
  const prev = h("button.icon-btn", { type: "button", "aria-label": word("prev"), title: word("prev") + " (K)", onclick: () => step(-1) }, iconEl("left"));
  const next = h("button.icon-btn", { type: "button", "aria-label": word("next"), title: word("next") + " (J)", onclick: () => step(1) }, iconEl("right"));
  const picker = h("button.btn.ghost.va-index", { type: "button", onclick: overview, "aria-label": word("taskList") }, count, iconEl("chevron"));
  const toVerdict = button("toVerdict", () => finish());
  toVerdict.prepend(issues);
  const bar = h("div.va-bar.glass", { role: "region", "aria-label": word("verdict") },
    h("div.va-nav", {}, prev, picker, next), progress, toVerdict);
  const goTask = task => show(spec.tasks.indexOf(task));
  function step(delta) {
    if (!verdict.hidden || document.body.classList.contains("rail-open")) return;
    if (index + delta === end) finish();
    else if (index + delta >= first) show(index + delta);
  }
  function show(i, focus = true) {
    const direction = verdict.hidden ? Math.sign(i - index) : 0;
    viewers[index]?.stop();
    for (const clip of rechecks?.querySelectorAll("video") || []) clip.pause();
    const previous = cards[index] || rechecks;
    if (previous) {
      const row = bar.querySelector(".va-decisions");
      if (row) previous.append(row);
      previous.hidden = true;
    }
    index = i;
    try { sessionStorage.setItem(placeKey, String(index)); } catch {}
    const card = i < 0 ? rechecks : (cards[i] ??= taskCard(spec.tasks[i], i));
    if (!card.isConnected) $("#main").insertBefore(card, verdict);
    card.hidden = bar.hidden = false;
    verdict.hidden = true;
    title.classList.remove("with-verdict");
    prev.disabled = i === first;
    next.disabled = i === end - 1;
    count.textContent = i < 0 ? word("recheck") : (i + 1) + " / " + end;
    const row = card.querySelector(".va-decisions");
    if (row) bar.insertBefore(row, progress);
    card.append(bar);
    setVisual(state, seq);
    if (focus) {
      window.scrollTo({ top: 0, behavior: "instant" });
      const heading = card.querySelector("h2");
      heading.focus({ preventScroll: true });
      play(heading, [{ opacity: .65, translate: `${direction * 6}px 0` }, { opacity: 1, translate: "0 0" }], { duration: 190 });
    }
  }
  function overview() {
    const jump = i => { close(); show(i); };
    const entry = (i, title, status) => h("button.va-entry", { type: "button", "aria-current": i === index ? "step" : null, onclick: () => jump(i) },
      h("b", {}, i < 0 ? iconEl("history") : String(i + 1)), h("span", {}, title), h("small", {}, status));
    const remaining = spec.tasks.findIndex(task => !state.taskDecisions?.[task.id]);
    const close = openModal(h("div", {}, h("h2.modal-title", {}, word("taskList")),
      h("p.va-meta", {}, progress.textContent),
      remaining >= 0 && h("button.link-btn.va-resume", { type: "button", onclick: () => jump(remaining) }, t("va.nextTask", spec.tasks[remaining].title)),
      rechecks && entry(-1, word("recheck"), t("va.barRecheck", (spec.replies || []).filter(r => state.resolutions[r.ref] !== "fixed").length)),
      spec.tasks.map((task, i) => {
        const d = state.taskDecisions?.[task.id];
        const pins = state.marks.filter(m => m.task === task.id).length;
        const status = [d ? t(decisionLabels[d.choice]) : word("waiting"),
          pins && word("markCount") + " · " + pins,
          state.checks[task.id] ? word("manual") : task.manualOnly ? word("try") :
            hasGap(task) && word(state.gaps[task.id] ? "acceptGap" : "gap")].filter(Boolean).join(" · ");
        return entry(i, task.title, status);
      }),
      h("div.modal-actions", {}, button("cancel", () => close()))));
  }
  renderers.push(s => {
    const gap = spec.tasks.filter(task => hasGap(task) && !s.gaps[task.id] && !s.checks[task.id]);
    const manual = spec.tasks.filter(task => task.manualOnly && !s.checks[task.id]);
    const open = (spec.replies || []).filter(r => s.resolutions[r.ref] !== "fixed");
    const requested = spec.tasks.filter(task => s.marks.some(m => m.task === task.id && m.recheck && !m.recheck.confirmed));
    const rejected = spec.tasks.filter(task => ["reject", "later"].includes(s.taskDecisions?.[task.id]?.choice));
    const line = (key, tasks) => tasks.map(task => h("li", {}, h("button.link-btn", { type: "button", onclick: () => goTask(task) }, `«${task.title}»`), " ", word(key)));
    outstanding.replaceChildren(...line("needsGap", gap), ...line("needsManual", manual),
      ...(open.length ? [h("li", {}, h("button.link-btn", { type: "button", onclick: () => show(-1) }, word("recheck")), word("needsRecheck").startsWith(":") ? "" : " ", word("needsRecheck"))] : []),
      ...line("retry.needs", requested),
      ...line("pendingDecisions", rejected));
    outstanding.hidden = !outstanding.childElementCount;
    blockedByTasks = Boolean(gap.length || manual.length || open.length || rejected.length || requested.length);
    syncApproval();
    const decided = spec.tasks.filter(task => s.taskDecisions?.[task.id]);
    progress.textContent = t("va.decided", decided.length, end);
    picker.title = progress.textContent;
    issues.hidden = !outstanding.childElementCount;
    issues.title = [gap.length && t("va.barGap", gap.length), manual.length && t("va.barManual", manual.length),
      (open.length + requested.length) && t("va.barRecheck", open.length + requested.length), rejected.length && t("va.barRejected", rejected.length)].filter(Boolean).join(" · ");
    toVerdict.classList.toggle("primary", decided.length === end);
  });
  const recap = h("div.va-recap");
  const verdict = h("section.va-verdict", { hidden: true },
    h("button.link-btn", { type: "button", onclick: () => show(index) }, iconEl("left"), word("back")),
    h("h2", {}, word("verdict")), changed, recap, outstanding, h("label.va-label", { for: "va-note" }, word("note")), note, error, h("div.va-buttons", {}, approve, back));
  renderers.push(s => {
    recap.replaceChildren(...spec.tasks.map(task => {
      const decision = s.taskDecisions?.[task.id];
      const marks = s.marks.filter(m => m.task === task.id);
      return h("button.va-entry", { type: "button", onclick: () => goTask(task) },
        h("span", {}, task.title), h("small", {}, decision ? t(decisionLabels[decision.choice]) : word("waiting")),
        decision?.note && h("span.va-meta", {}, decision.note), marks.map(m => h("span.va-meta", {}, m.label + " · " + word(m.side) + " · " + m.text)));
    }));
  });
  function finish() {
    viewers[index]?.stop();
    for (const clip of rechecks?.querySelectorAll("video") || []) clip.pause();
    (cards[index] || rechecks).hidden = bar.hidden = true;
    verdict.hidden = false;
    title.classList.add("with-verdict");
    note.focus({ preventScroll: true });
    note.scrollIntoView({ block: "center", behavior: "instant" });
    play(recap, [{ opacity: .64, translate: "0 4px" }, { opacity: 1, translate: "0 0" }], { duration: 180 });
  }
  const range = spec.range;
  const rev = (ref, sha) => h("span", {}, ref && !/^[0-9a-f]{40,64}$/i.test(ref) ? ref + " " : "", h("code", { title: sha }, sha.slice(0, 8)));
  function help() {
    const close = openModal(h("div.help", {}, h("h2.modal-title", {}, t("keys.title")), h("dl.keys", {},
      ...[["← → / K J", "moveKeys"], ["1–4", "decideKeys"], ["B", "switchKeys"], ["M", "markKeys"]].map(([key, text]) =>
        [h("dt", {}, h("kbd", {}, key)), h("dd", {}, word(text))]),
      h("dt", {}, h("kbd", {}, "Tab")), h("dd", {}, word("controlKeys")),
      h("dt", {}, h("kbd", {}, "← ↑ ↓ →")), h("dd", {}, word("arrowKeys")),
      h("dt", {}, h("kbd", {}, shortcut("⌘↵"))), h("dd", {}, word("jumpVerdict"))),
      h("div.modal-actions", {}, h("button.btn.primary", { type: "button", onclick: () => close() }, t("keys.ok")))));
  }
  const flow = liveTaskFlow(round, id => {
    const target = spec.tasks.find(t => t.id === id);
    if (target) {
      goTask(target);
      cards[index]?.scrollIntoView({ block: "start", behavior: "instant" });
    }
  }, syncApproval);
  const title = h("header.top.va-head", {}, eyebrow({ ...env, help }), roundTabs(env),
    h("details.va-brief", {}, h("summary", {}, h("h1", {}, spec.title), iconEl("chevron")),
      h("div.va-revisions", {}, word("title"), rev(range.baseRef, range.base), h("span", {}, "→"), rev(range.headRef, range.head)),
      h("ul.va-summary", {}, spec.summary.map(line => h("li", {}, line)))),
    flow.el,
    issueCards(spec, { criteria: true }));
  document.body.classList.add("visual-mode");
  hideBar();
  $(".skip-link").textContent = word("jump");
  $("#toc").replaceChildren();
  $("#main").replaceChildren(title, verdict);
  document.title = spec.title + " — decide";
  let start = first;
  try {
    const saved = Number(sessionStorage.getItem(placeKey) ?? first);
    if (Number.isInteger(saved) && saved >= first && saved < end) start = saved;
  } catch {}
  const editing = ["conditional", "later"].includes(draft?.choice) && typeof draft.text === "string";
  const restore = spec.tasks.findIndex(task => task.id === draft?.task && (editing || task.evidence.some(e => e.id === draft.evidence)));
  show(restore >= 0 ? restore : start, false);
  if (restore >= 0 && editing) {
    // A save can reach the server just as the browser leaves the previous page.
    const saved = state.taskDecisions?.[draft.task];
    if (saved?.choice === draft.choice && saved.note === draft.text.trim()) remember(null, undefined);
    else bar.querySelector(`[data-choice="${draft.choice}"]`)?.click();
  } else if (restore >= 0) viewers[restore].current()?.restore(draft);
  draft = null;
  function keydown(e) {
    if (e.repeat || e.isComposing || e.ctrlKey || e.metaKey || e.altKey || modalOpen() || !verdict.hidden ||
      e.target.closest("input, textarea, select, [contenteditable], [role=combobox], video")) return;
    const view = viewers[index]?.current();
    if (document.body.classList.contains("rail-open")) return;
    if (e.key === "Escape") view?.cancelMark();
    if (e.target.closest(".va-plane.drawing")) return;
    if (e.key === "ArrowRight" || e.key === "ArrowLeft") {
      e.preventDefault();
      step(e.key === "ArrowRight" ? 1 : -1);
    }
    if (e.code === "KeyM") view?.markImage();
    if (e.code === "KeyB") view?.swap();
    if (/^[1-4]$/.test(e.key)) bar.querySelectorAll(".va-decisions button")[Number(e.key) - 1]?.click();
  }
  document.addEventListener("keydown", keydown);
  let requested = 0;
  let applied = 0;
  const refresh = async () => {
    const request = ++requested;
    try {
      const fresh = await getRound(round.id);
      if (!active || request < applied) return;
      applied = request;
      if (fresh.seq < seq) {
        if (fresh.flow?.outdated?.length && !flow.outdated) {
          flow.setFlow(fresh.flow);
          flow.setEvidence({ visual: state });
        }
        return;
      }
      if (fresh.status !== "pending") return env.switchTo(round.id);
      flow.setFlow(fresh.flow);
      setVisual(fresh.visual, fresh.seq);
    } catch {}
  };
  const off = onEvent("reconnect", refresh);
  const journal = flow.watchJournal(refresh);
  holdReload("view", () => pending.size > 0 || sending || note.value.trim() || Boolean(document.querySelector(".va-compose textarea")?.value));
  return { id: round.id, mode: "visual", spec, setVisual, help, step, setDialog() {},
    finish() { if (!modalOpen()) finish(); },
    stop() {
      $(".skip-link").textContent = t("a11y.skip");
      active = false;
      off();
      journal();
      document.removeEventListener("keydown", keydown);
      holdReload("view", () => false);
      for (const v of viewers) v?.stop();
      document.body.classList.remove("visual-mode");
    }
  };
}

// Delivery updates repaint Done. Retain the open capture and playhead for this settled round.
let lastEvidence;
function completedEvidence(spec, result, stay) {
  if (!spec?.tasks) return null;
  const layout = defaultImageLayout();
  if (lastEvidence?.id === result.round && lastEvidence.layout === layout) return lastEvidence.el;
  const body = h("div");
  const viewers = [];
  const details = h("details.va-completed", {}, h("summary", {}, word("revisit")), body);
  details.ontoggle = () => {
    if (!details.open) { for (const viewer of viewers) viewer.stop(); return; }
    stay?.();
    if (body.childElementCount) return;
    for (const reply of spec.replies || []) body.append(recheck(reply, spec.tasks));
    for (const task of spec.tasks) {
      const gallery = taskEvidence(task, result.range || spec.range, null);
      gallery.setMarks(result.marks || []);
      viewers.push(gallery);
      body.append(h("section.va-try", {}, h("h3", {}, task.title), issueCards(task, { criteria: true }), h("p", {}, task.afterText), gallery.el,
        task.gap && h("p.va-gap", {}, task.gap)));
    }
  };
  lastEvidence = { id: result.round, layout, el: details };
  return details;
}

export function visualSummary(result, spec, stay) {
  const title = id => spec?.tasks?.find(task => task.id === id)?.title || id;
  return h("section.sum.va-result", {}, h("h3.sum-h", {}, word(result.verdict === "approve" ? "approved" : "returned")),
    result.note && h("p", {}, result.note),
    Object.keys(result.taskDecisions || {}).length > 0 && h("ul", {}, Object.entries(result.taskDecisions).map(([id, d]) =>
      h("li", {}, h("b", {}, title(id)), " · ", t(decisionLabels[d.choice]), d.note && " — " + d.note))),
    result.marks?.length > 0 && h("ol", {}, result.marks.map(m => h("li", {}, h("b", {}, m.text), " · ",
      [title(m.task), m.label, word(m.side), m.time != null ? seconds(m.time) : ""].filter(Boolean).join(" · ")))),
    result.replies?.length > 0 && h("section", {}, h("h4", {}, word("recheck")),
      h("ul", {}, result.replies.map(reply => h("li", {}, h("b", {}, reply.original?.text || spec?.replies?.find(r => r.ref === reply.ref)?.original?.text || reply.ref), " · ",
        word({ fixed: "fixed", open: "stillOpen" }[result.resolutions?.[reply.ref]] || "unchecked"))))),
    ...[["checks", "manual"], ["gaps", "acceptedGaps"]].map(([key, label]) => {
      const names = Object.keys(result[key] || {}).filter(id => result[key][id]).map(title);
      return names.length ? h("p", {}, h("b", {}, word(label)), " · ", names.join(", ")) : null;
    }),
    completedEvidence(spec, result, stay),
    result.digest && h("details.sum-raw", {}, h("summary", {}, t("sum.raw")), h("pre.done-digest", {}, result.digest)));
}
