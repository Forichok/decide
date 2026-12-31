import { markInfo } from "./recheck.js";
import { h, iconEl } from "../dom.js";
import { t } from "../i18n.js";
import { play, slideSelection } from "../motion.js";
import { openModal } from "../overlays.js";
import { visualChoice } from "./choice.js";
import { defaultImageLayout, storedImageLayout } from "./preference.js";
import { playback, seconds } from "./playback.js";

const sides = ["before", "after"];
const clamp = value => Math.min(1, Math.max(0, value));
const word = name => t("va." + name);
const action = (key, click) => h("button.btn.sm", { type: "button", onclick: click }, word(key));
const point = (event, el) => {
  const rect = el.getBoundingClientRect();
  return { x: clamp((event.clientX - rect.left) / rect.width), y: clamp((event.clientY - rect.top) / rect.height) };
};
export function themeName(theme) {
  return ["light", "dark", "system"].includes(theme) ? t("settings4.theme." + theme) : theme;
}
export function captureLabel(evidence) {
  const label = evidence.label.toLocaleLowerCase();
  const theme = themeName(evidence.theme);
  const named = [theme, evidence.theme].some(name => name && label.includes(name.toLocaleLowerCase()));
  return [evidence.label, evidence.viewport, !named && theme].filter(Boolean).join(" · ");
}
function selection(first, last) {
  const w = Math.abs(last.x - first.x), h = Math.abs(last.y - first.y);
  return w > .008 && h > .008 ? { x: Math.min(first.x, last.x), y: Math.min(first.y, last.y), w, h } : first;
}
export function marker(mark, label) {
  const region = mark.w > 0 && mark.h > 0;
  const el = h("span.va-pin", { class: region ? "area" : "", "aria-hidden": "true", title: mark.text || "" }, label);
  el.style.left = (mark.x * 100) + "%"; el.style.top = (mark.y * 100) + "%";
  if (region) { el.style.width = (mark.w * 100) + "%"; el.style.height = (mark.h * 100) + "%"; }
  return el;
}

function drawAttention(pin) {
  const scale = pin.classList.contains("area") ? 1 : 1.18;
  play(pin, [{ opacity: .6, scale }, { opacity: 1, scale: 1 }], { duration: 240 });
}

// The place the remark is about, kept in sight above the words: the dialog covers the capture itself.
function spot(asset, anchor) {
  if (anchor.time != null || anchor.x == null || !asset?.image) return null;
  const img = h("img", { src: asset.image, alt: "" });
  const plane = h("div.va-plane", {}, img, marker(anchor, "+"));
  const frame = h("div.va-spot", { "aria-hidden": "true" }, plane);
  const centre = () => {
    const y = (anchor.y + (anchor.h || 0) / 2) * plane.offsetHeight;
    frame.scrollTop = Math.max(0, y - frame.clientHeight / 2);
  };
  img.addEventListener("load", centre);
  requestAnimationFrame(centre);
  return frame;
}

function compose(anchor, task, evidence, save, finished, remember, initial) {
  const owner = Symbol();
  const note = h("textarea.note", { rows: 3, maxlength: 4000, id: "va-remark", "data-autofocus": true });
  const submit = action("saveMark", async () => {
    if (!note.value.trim() || submit.disabled) return;
    submit.disabled = true;
    note.readOnly = true;
    if (await save({ ...anchor, op: "mark", task: task.id, evidence: evidence.id, text: note.value.trim() })) {
      remember(null, owner);
      if (note.isConnected) close();
    } else submit.disabled = note.readOnly = false;
  });
  submit.classList.add("primary");
  note.value = initial || "";
  submit.disabled = !note.value.trim();
  note.oninput = () => {
    submit.disabled = !note.value.trim();
    remember(note.value ? { task: task.id, evidence: evidence.id, anchor, text: note.value } : null, owner);
  };
  if (initial) note.oninput();
  note.onkeydown = e => {
    if ((e.ctrlKey || e.metaKey) && e.key === "Enter" && !e.isComposing) {
      e.preventDefault(); e.stopPropagation(); submit.click();
    }
  };
  const close = openModal(h("div.va-compose", {}, h("h2.modal-title", {}, word(anchor.time != null ? "remarkFrame" : "remarkShot")),
    h("p.va-meta", {}, [evidence.label, word(anchor.side), anchor.time != null ? seconds(anchor.time) : null].filter(Boolean).join(" · ")),
    spot(evidence[anchor.side], anchor),
    h("label.va-label", { for: "va-remark" }, word("remark")),
    note, h("div.modal-actions", {}, action("cancel", () => close()), submit)), {
    onClose() { if (!note.readOnly) remember(null, owner); finished(); }
  });
}

export function evidenceViewer(task, evidence, range, save, remember) {
  const figures = {}, panes = {}, planes = {}, layers = {}, clips = [];
  const has = kind => sides.some(side => evidence[side]?.[kind]);
  const readOnly = !save;
  let kind = has("image") ? "image" : "video";
  const sameImages = sides.every(side => evidence[side]?.image);
  let wipe = sameImages && defaultImageLayout() === "wipe";
  // Until the reader picks a layout, each capture takes the one that shows it at a readable size.
  let chosen = storedImageLayout() !== null;
  let zoom = 1, expanded = "", marking = false, syncing = false;
  let marks, player;
  const view = h("div.va-compare");
  // Measure the space available for layouts, even when the wipe is narrower.
  const stage = h("div.va-stage", {}, view);
  const hint = h("p.va-meta", { hidden: true }, word("placeHint"));
  const controls = h("div.va-controls");
  function preservePosition(fn) {
    // The point in the middle of the pane stays in the middle after the change. A pane that stood at an
    // edge stays at that edge: one that showed the top of the capture still shows it.
    const visible = panes[expanded || "after"];
    const axis = (pos, size, full) => (pos <= 1 ? "start" : pos >= full - size - 1 ? "end" : (pos + size / 2) / (full || 1));
    const x = axis(visible.scrollLeft, visible.clientWidth, visible.scrollWidth);
    const y = axis(visible.scrollTop, visible.clientHeight, visible.scrollHeight);
    const place = (at, size, full) => (at === "start" ? 0 : at === "end" ? full - size : at * full - size / 2);
    fn(); update();
    for (const pane of Object.values(panes)) {
      if (!pane.clientWidth) continue;
      pane.scrollLeft = place(x, pane.clientWidth, pane.scrollWidth);
      pane.scrollTop = place(y, pane.clientHeight, pane.scrollHeight);
    }
  }
  const choose = (key, fn) => action(key, (event) => {
    const previous = [kind, expanded, wipe];
    slideSelection(event.currentTarget.parentElement, () => preservePosition(fn));
    if (previous[0] !== kind || previous[1] !== expanded || previous[2] !== wipe) {
      for (const fig of Object.values(figures)) {
        if (!fig.hidden) play(fig.firstElementChild, [{ opacity: .55 }, { opacity: 1 }], { duration: 150 });
      }
      if (!divider.hidden && !divider.disabled) play(divider, [{ opacity: .4 }, { opacity: 1 }], { duration: 180 });
    }
  });
  const photos = choose("photo", () => { kind = "image"; expanded = ""; player?.pause(); });
  const motion = choose("video", () => { kind = "video"; expanded = ""; marking = false; });
  const split = choose("split", () => { wipe = false; expanded = ""; chosen = true; });
  const dividerMode = choose("wipe", () => { wipe = true; expanded = ""; chosen = true; });
  const markButton = action("markProblem", () => marking ? cancelMark() : markImage());
  const zoomControl = visualChoice(word("zoom"), [1, 1.5, 2, 3].map(n => [String(n), n === 1 ? word("zoomFit") : (n * 100) + "%"]), value => {
    preservePosition(() => { zoom = Number(value); });
  }, "va-zoom");
  const divider = h("input.va-divider", { type: "range", min: 0, max: 100, value: 50, "aria-label": word("divider") });
  divider.oninput = () => {
    view.style.setProperty("--cut", divider.value + "%");
    updateMarkButton();
  };
  const picker = h("div.va-format", {}, has("image") && has("video") ? [photos, motion] : []);
  const layouts = h("div.va-format");
  const info = h("button.icon-btn.va-info", { type: "button", title: word("details"), "aria-label": word("details"), onclick: () => {
    const close = openModal(h("div", {}, h("h2.modal-title", {}, word("details")),
      h("p", {}, captureLabel(evidence)), h("p", {}, [evidence.fixture, evidence.state].join(" · ")),
      sides.map(side => h("p", {}, word(side) + " · ", h("code", {}, range[side === "before" ? "base" : "head"]))),
      h("div.modal-actions", {}, h("button.btn", { type: "button", onclick: () => close() }, t("keys.ok")))));
  } }, iconEl("help"));
  controls.append(picker, layouts, zoomControl, markButton);
  const list = h("ol.va-marks", { hidden: true });
  const expandButtons = {}, timeButtons = {}, resetCursor = {};
  function addMark(side, anchor, initial) {
    player?.pause();
    compose({ ...anchor, side }, task, evidence, save, () => { marking = false; update(); }, remember, initial);
  }
  for (const side of sides) {
    const asset = evidence[side] || {};
    const layer = layers[side] = h("div.va-marks-layer");
    const img = asset.image && h("img", { src: asset.image, alt: evidence.label + " · " + word(side), draggable: "false", loading: "lazy" });
    const video = asset.video && h("video", { src: asset.video, playsinline: true, preload: "metadata", "aria-label": evidence.label + " · " + word(side) });
    if (video) { video.muted = true; clips.push({ side, video, cue: asset.cue || 0 }); }
    const plane = planes[side] = h("div.va-plane", {}, img, video, layer);
    if (img) {
      const sizeImage = () => {
        view.style.setProperty(`--${side}-aspect`, String(img.naturalWidth / img.naturalHeight));
        view.style.setProperty(`--${side}-width`, img.naturalWidth + "px");
      };
      img.addEventListener("load", () => { sizeImage(); autoLayout(); updateMarkButton(); });
      if (img.naturalHeight) sizeImage();
    }
    const status = h("p.va-empty", { hidden: true }, word("loadFailed"));
    for (const media of [img, video].filter(Boolean)) media.addEventListener("error", () => { status.hidden = false; });
    let start = null, ghost = null, cursor = { x: .5, y: .5 };
    const clear = () => { start = null; ghost?.remove(); ghost = null; };
    const preview = anchor => { ghost?.remove(); ghost = marker(anchor, "+"); plane.append(ghost); };
    resetCursor[side] = clear;
    plane.onpointerdown = e => {
      if (readOnly || (!marking && e.pointerType !== "mouse") || kind !== "image" || !img || !img.naturalWidth || e.button !== 0) return;
      e.preventDefault(); start = point(e, plane); plane.setPointerCapture(e.pointerId); preview(start);
    };
    plane.onpointermove = e => { if (start) preview(selection(start, point(e, plane))); };
    plane.onpointercancel = clear;
    plane.onpointerup = e => {
      if (!start) return;
      const anchor = selection(start, point(e, plane)); clear(); addMark(side, anchor);
    };
    plane.onfocus = () => {
      if (!marking || !img || !img.naturalWidth) return;
      const frame = pane.getBoundingClientRect();
      const cut = Number(divider.value) / 100;
      const mid = !divider.hidden ? (side === "before" ? cut / 2 : (1 + cut) / 2) : .5;
      cursor = point({ clientX: frame.left + mid * frame.width, clientY: frame.top + frame.height / 2 }, plane);
      preview(cursor);
    };
    plane.onblur = clear;
    plane.onkeydown = e => {
      if (!marking || !img || !img.naturalWidth) return;
      const move = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[e.key];
      if (move) {
        e.preventDefault();
        cursor = { x: clamp(cursor.x + move[0] * .025), y: clamp(cursor.y + move[1] * .025) };
        preview(cursor);
        ghost.scrollIntoView({ block: "nearest", inline: "nearest", behavior: "instant" });
        // The focused image may cross under the other half of a wipe.
        if (!divider.hidden) {
          const bounds = view.getBoundingClientRect();
          const x = (ghost.getBoundingClientRect().left + ghost.offsetWidth / 2 - bounds.left) / bounds.width * 100;
          const cut = Number(divider.value);
          divider.value = String(side === "before" ? Math.max(cut, x + 5) : Math.min(cut, x - 5));
          divider.oninput();
        }
      }
      else if (["Enter", " "].includes(e.key)) { e.preventDefault(); clear(); addMark(side, cursor); }
    };
    const pane = panes[side] = h("div.va-scroll", {}, h("div.va-canvas", {}, plane));
    pane.onscroll = () => {
      if (syncing) return;
      const other = panes[side === "before" ? "after" : "before"];
      if (!other?.clientWidth || !pane.clientWidth) return;
      syncing = true;
      other.scrollLeft = pane.scrollLeft; other.scrollTop = pane.scrollTop;
      syncing = false;
    };
    const expand = expandButtons[side] = choose(side, () => { expanded = expanded === side ? "" : side; });
    layouts.append(expand);
    const stamp = timeButtons[side] = action(side === "after" ? "markAfter" : "markBefore", () => addMark(side, { time: video.currentTime }));
    const missing = h("p.va-empty", {}, word("noCapture"));
    const fig = figures[side] = h("figure.va-side", { dataset: { side } },
      h("figcaption", {}, word(side)),
      pane, missing, status, stamp, asset.unmatched && h("p.va-unmatched", {}, word("unmatched") + " · " + asset.unmatched));
    view.append(fig);
  }
  if (sameImages) layouts.append(split, dividerMode);
  view.append(divider);
  if (clips.length) player = playback(clips);
  const block = h("section.va-evidence", {}, h("div.va-evidence-head", {},
    h("h3", {}, evidence.label), task.evidence.length === 1 && h("span.va-meta", {}, captureLabel(evidence).slice(evidence.label.length))),
    controls, info, hint, stage, player?.el, list);
  function update() {
    const activeWipe = wipe && kind === "image" && !expanded;
    view.classList.toggle("marking", marking);
    view.classList.toggle("editable", !readOnly && kind === "image");
    view.classList.toggle("wipe", activeWipe); view.classList.toggle("one", Boolean(expanded));
    view.classList.toggle("fit", kind === "image");
    view.style.setProperty("--zoom", String(zoom));
    divider.hidden = !activeWipe;
    divider.disabled = marking;
    layouts.hidden = !has(kind);
    split.hidden = dividerMode.hidden = kind !== "image";
    zoomControl.hidden = kind !== "image";
    markButton.hidden = readOnly || kind !== "image";
    const markLabel = word(marking ? "cancel" : "markProblem");
    markButton.title = markLabel + (marking ? " (Esc)" : " (M)");
    markButton.setAttribute("aria-label", markLabel);
    markButton.replaceChildren(iconEl(marking ? "x" : "pointer"), h("span.va-mark-name", {}, markLabel));
    updateMarkButton();
    hint.hidden = !marking;
    for (const [b, state] of [[photos, kind === "image"], [motion, kind === "video"], [split, !activeWipe && !expanded], [dividerMode, activeWipe], [markButton, marking]]) b.setAttribute("aria-pressed", String(state));
    if (player) player.el.hidden = kind !== "video";
    for (const side of sides) {
      const fig = figures[side], plane = planes[side], asset = evidence[side];
      if (!marking) resetCursor[side]();
      fig.hidden = Boolean(expanded && expanded !== side);
      panes[side].hidden = !asset?.[kind]; fig.querySelector(".va-empty").hidden = Boolean(asset?.[kind]);
      for (const media of plane.querySelectorAll("img, video")) media.hidden = media.tagName !== (kind === "video" ? "VIDEO" : "IMG");
      plane.classList.toggle("drawing", marking && Boolean(asset?.image));
      plane.tabIndex = marking && asset?.image ? 0 : -1;
      if (plane.tabIndex === 0) { plane.setAttribute("role", "button"); plane.setAttribute("aria-label", word(side) + " · " + word("markProblem")); }
      else { plane.removeAttribute("role"); plane.removeAttribute("aria-label"); }
      layers[side].hidden = kind !== "image";
      timeButtons[side].hidden = readOnly || kind !== "video" || !asset?.video;
      expandButtons[side].title = expanded === side ? word("collapse") : word("expand") + " · " + word(side);
      expandButtons[side].setAttribute("aria-pressed", String(expanded === side));
      expandButtons[side].disabled = !asset?.[kind];
    }
  }
  function setMarks(all) {
    const next = all.filter(m => m.task === task.id && m.evidence === evidence.id);
    if (marks && marks.length === next.length && marks.every((m, i) => m.id === next[i].id && JSON.stringify(m.recheck) === JSON.stringify(next[i].recheck))) return;
    const previous = marks && new Set(marks.map(m => m.id));
    marks = next;
    const pins = new Map();
    marks.forEach((m, i) => {
      if (m.time == null && m.x != null) pins.set(m, marker(m, i + 1));
    });
    for (const side of sides) layers[side].replaceChildren(...marks.filter(m => m.side === side && pins.has(m)).map(m => pins.get(m)));
    list.hidden = !marks.length;
    list.replaceChildren(...marks.map((m, i) => h("li", {}, h("button.va-mark-row", { type: "button", onclick: () => {
      kind = m.time == null ? "image" : "video"; expanded = m.side; marking = false; update();
      if (m.time != null) player?.go(m.side, m.time);
      else {
        const pin = pins.get(m);
        pin?.scrollIntoView({ block: "nearest", inline: "center", behavior: "instant" });
        if (pin) drawAttention(pin);
      }
    } }, h("b", {}, i + 1), h("span", {}, m.text), h("small", {}, [word(m.side), m.time != null ? seconds(m.time) : ""].filter(Boolean).join(" · "))), markInfo(m, save))));
    if (previous && list.getClientRects().length) marks.forEach((m, i) => {
      if (previous.has(m.id)) return;
      const pin = pins.get(m);
      if (pin) drawAttention(pin);
      play(list.children[i], [{ opacity: .45, translate: "0 3px" }, { opacity: 1, translate: "0 0" }], { duration: 200 });
    });
  }
  // Side by side is for captures that stay readable at half the pane; a wider one opens under the wipe.
  function autoLayout() {
    if (chosen || !sameImages || kind !== "image" || expanded || marking) return;
    const width = stage.clientWidth;
    // the capture's own CSS width ("390 × 844"), not its pixels: a phone shot taken at scale 2 is half as wide
    const css = Number(String(evidence.viewport || "").match(/(\d{3,5})\s*[×x]\s*\d{3,5}/)?.[1]) || 0;
    const natural = css || Math.max(...sides.map(side => planes[side].querySelector("img")?.naturalWidth || 0));
    if (!width || !natural) return;
    const next = (width - 8) / 2 < natural * 0.6;
    if (next === wipe) return;
    wipe = next; update();
  }
  if (sameImages && "ResizeObserver" in window) new ResizeObserver(autoLayout).observe(stage);
  update();
  function markSide() {
    if (expanded && evidence[expanded]?.image) return expanded;
    return evidence.after?.image && (!wipe || divider.value !== "100") ? "after" : "before";
  }
  function updateMarkButton() {
    markButton.disabled = !marking && !planes[markSide()].querySelector("img")?.naturalWidth;
  }
  function markImage() {
    const side = markSide();
    if (readOnly || !planes[side].querySelector("img")?.naturalWidth) return;
    player?.pause();
    kind = "image"; marking = true;
    if (expanded && !evidence[expanded]?.image) expanded = "";
    update();
    hint.scrollIntoView({ block: "nearest", behavior: "instant" });
    planes[side].focus({ preventScroll: true });
    play(hint, [{ opacity: .48 }, { opacity: 1 }], { duration: 180 });
  }
  function cancelMark() {
    if (!marking) return;
    marking = false;
    update();
    markButton.focus({ preventScroll: true });
  }
  function swap() {
    if (sides.every(side => evidence[side]?.[kind])) expandButtons[expanded === "before" ? "after" : "before"].click();
  }
  function restore({ anchor, text }) {
    if (!sides.includes(anchor?.side) || !evidence[anchor.side] || typeof text !== "string") return;
    if (anchor.time != null) {
      kind = "video";
      player?.go(anchor.side, anchor.time);
      update();
    }
    addMark(anchor.side, anchor, text);
  }
  return { el: block, setMarks, markImage, cancelMark, swap, restore, stop: () => player?.pause() };
}
