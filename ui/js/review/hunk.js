// review/hunk.js — one piece of the diff: its bar (file, where, tools), the lines in one column, and
// what was said on them: saved comments, questions with the agent's answers, and the box being typed in.
// A click on a line opens the box there.
//
// A piece opens on what a person should read: the key places the agent named, with a few lines around
// each. Its other lines are folded into gaps, and three things bring them back:
//   a gap's own buttons       20 more lines of the hunk, or all of them
//   "Lines around"            20 more lines of the file above and below the hunk
//   "Whole file"              the file with every hunk of its diff laid in
// A piece with no key place is shown whole when it is short, by its first lines when it is long, and
// folded when its chapter has key places elsewhere. A long test file lists the names of its tests.

import { issueCards } from "../issues/index.js";
import { createExposure } from "./exposure.js";
import { renderFinding } from "./reviewers.js";
import { resolutionMark } from "./resolved.js";
import { renderDecision } from "./decisions.js";
import { h, iconEl } from "../dom.js";
import { t } from "../i18n.js";
import { md, mdInline } from "../md.js";
import { reviewFile } from "../net.js";
import { toast } from "../overlays.js";
import { play, slideSelection } from "../motion.js";
import { lexer } from "./syntax.js";
import { intraline, splitTokens } from "./intraline.js";

const KINDS = ["fix", "question", "nit"];
const keyOf = (x) => (Number.isInteger(x.line) ? `${x.side === "old" ? "old" : "new"}:${x.line}` : "");

const CONTEXT = 3; // lines kept around a key place
const NOTE_CONTEXT = 2; // and around a line somebody wrote on
const LONG = 60; // a hunk longer than this opens on its first lines
const HEAD = 20;
const STEP = 20; // what one press of "more" shows
const TEST_LIST = 30; // a test file longer than this opens as a list of its tests
const TEST_NAME = /^\s*(?:test|it|describe)(?:\.\w+)*\(\s*(["'`])(.+?)\1/;

// ---- the lines
const lineKey = (l) => (l.t === "del" ? `old:${l.o}` : `new:${l.n}`);
const sign = (kind) => (kind === "add" ? "+" : kind === "del" ? "−" : "");
// The text of a line in its colours: what syntax.js made of it, each coloured run in a span.
const code = (pairs, mark) => splitTokens(pairs, mark).map(([cls, text, changed]) => {
  const token = cls ? h(`span.tk-${cls}`, {}, text) : text;
  return changed ? h(`span.cr-intraline${mark.whitespace ? ".whitespace" : ""}`, {}, token) : token;
});
// place: undefined off a key place, else its kind.
function lineRow(l, place, pairs, owner, mark) {
  return h(`tr.cr-line.${l.t}${place === undefined ? "" : `.focus${place ? `.kind-${place}` : ""}`}`, { tabindex: "-1", dataset: { key: lineKey(l), owner } }, h("td.n", {}, l.o ?? ""), h("td.n", {}, l.n ?? ""), h("td.s", {}, sign(l.t)), h("td.t", {}, pairs ? code(pairs, mark) : l.text));
}
const eolRow = () => h("tr.eol", {}, h("td.n"), h("td.n"), h("td.s"), h("td.t", {}, t("cr.noeol")));
// A line outside every hunk is read only.
const farRow = (l) => h(`tr.far${l.t === "ctx" ? "" : `.${l.t}`}`, {}, h("td.n", {}, l.o ?? ""), h("td.n", {}, l.n ?? ""), h("td.s", {}, sign(l.t)), h("td.t", {}, l.code ? code(l.code) : l.text));

const fill = (set, from, to, n) => {
  for (let i = Math.max(0, from); i <= Math.min(n - 1, to); i++) set.add(i);
};

// Where a key place sits in the piece's lines: { first, at, last }, at its first line of the new file;
// null when none of its lines is here.
function spanOf(lines, place) {
  const inside = lines.map((l, i) => (l.t !== "del" && l.n >= place.from && l.n <= place.to ? i : -1)).filter((i) => i >= 0);
  if (!inside.length) return null;
  let first = inside[0];
  // The lines removed just above belong to the place: they are what the new lines replaced.
  while (first > 0 && lines[first - 1].t === "del") first--;
  return { first, at: inside[0], last: inside.at(-1), place };
}

// The tests a piece adds or touches, by name: [{ i, name }].
const testNames = (lines) => lines.map((l, i) => (l.t === "del" ? null : { i, name: TEST_NAME.exec(l.text)?.[2] })).filter((x) => x?.name);

// The file around the piece: what comes before its lines and what comes after, every other hunk of the
// file with its own marks.
function layFile(file, piece) {
  const text = file.text.split("\n");
  if (text.at(-1) === "") text.pop();
  const before = [];
  const after = [];
  if (file.side === "old") {
    const first = piece.oldLines ? piece.oldStart : piece.oldStart + 1;
    text.forEach((line, i) => (i + 1 < first ? before : i + 1 >= first + piece.oldLines ? after : []).push({ t: "ctx", text: line, o: i + 1 }));
    return coloured(piece, before, after);
  }
  const hunks = (file.hunks ?? []).some((x) => x.id === piece.id) ? [...file.hunks].sort((a, b) => a.newStart - b.newStart) : [{ id: piece.id, newStart: piece.newStart, newLines: piece.newLines, lines: [] }];
  let into = before;
  let at = 1;
  const plain = (upTo) => {
    for (; at < upTo && at <= text.length; at++) into.push({ t: "ctx", text: text[at - 1], n: at });
  };
  for (const hunk of hunks) {
    // A hunk with no lines on this side sits after the line git names.
    const first = hunk.newLines ? hunk.newStart : hunk.newStart + 1;
    plain(first);
    if (hunk.id === piece.id) into = after;
    else {
      const marks = intraline(hunk.lines);
      for (const [i, l] of hunk.lines.entries()) into.push({ ...l, owner: hunk.id, mark: marks.get(i) });
    }
    at = first + hunk.newLines;
  }
  plain(text.length + 1);
  return coloured(piece, before, after);
}

// The file read from its first line, so that what a line ends inside (a comment, a long string) is
// known all the way down, through the piece's own lines.
function coloured(piece, before, after) {
  const read = lexer(piece.file);
  const paint = (list) => list.map((l) => ({ ...l, code: read(l.text, l.t) }));
  const above = paint(before);
  for (const l of piece.lines ?? []) read(l.text, l.t);
  return { before: above, after: paint(after) };
}

function where(piece) {
  if (piece.kind !== "hunk") return "";
  return `@@ −${piece.oldStart},${piece.oldLines} +${piece.newStart},${piece.newLines} @@${piece.section ? ` ${piece.section}` : ""}`;
}

const STATUS = { added: "cr.status.added", deleted: "cr.status.deleted", renamed: "cr.status.renamed", copied: "cr.status.copied" };
const PLAIN = { binary: "cr.plain.binary", rename: "cr.plain.rename", mode: "cr.plain.mode", empty: "cr.plain.empty" };

// s: the review's state (index.js). folded: the piece's chapter has key places elsewhere, or is one to
// skim: the piece opens as one folded line. Returns the piece's element; el.paint() lays what was said.
export function renderPiece(s, piece, { folded = false } = {}) {
  const isHunk = piece.kind === "hunk";
  const lines = isHunk ? piece.lines : [];
  const read = lexer(piece.file);
  const painted = lines.map((l) => read(l.text, l.t));
  const n = lines.length;
  const marks = intraline(lines);
  const compose = (d) => s.compose({ ...d, view: piece.id });
  const index = new Map(lines.map((l, i) => [lineKey(l), i]));
  const spans = isHunk ? s.focusOf(piece.id).map((place) => spanOf(lines, place)).filter(Boolean) : [];
  const inPlace = new Map(); // a line of a key place → the place's kind
  for (const sp of spans) for (let i = sp.first; i <= sp.last; i++) inPlace.set(i, sp.place.kind || "");
  const names = piece.test && !spans.length && n > TEST_LIST ? testNames(lines) : [];
  const listed = names.length > 0;

  // What the piece opens on, before anybody asked for more.
  const base = new Set();
  for (const sp of spans) fill(base, sp.first - CONTEXT, sp.last + CONTEXT, n);
  if (!spans.length && !folded && !listed) fill(base, 0, n > LONG ? HEAD - 1 : n - 1, n);
  // tab: the line that takes Tab (one stop per piece, the arrows walk the rest); back: the line the box
  // was opened from by key, where the focus returns when the box closes.
  const st = { all: false, more: new Set(), above: 0, below: 0, file: null, busy: false, tab: "", back: "" };

  // The lines on screen; null when it is all of them.
  function visible() {
    if (s.full || st.all || st.above === Infinity) return null;
    const set = new Set([...base, ...st.more]);
    // What was said on a line is never folded away, nor the line being written on.
    const said = [...s.notesOf(piece.id).map(keyOf),
      ...s.findingsOf(piece.id).map(f => keyOf(f.anchor)),
      ...s.resolutionsOf(piece.id).map(row => keyOf(row.anchor))];
    if (s.draft?.hunk === piece.id) said.push(keyOf(s.draft));
    for (const key of said) if (index.has(key)) fill(set, index.get(key) - NOTE_CONTEXT, index.get(key) + NOTE_CONTEXT, n);
    return set.size >= n ? null : set;
  }

  const tbody = h("tbody");
  const tool = (label, onclick, title) => h("button.cr-tool", { type: "button", onclick, ...(title ? { title } : {}) }, label);
  // "The whole piece" unfolds every line of the hunk; "Fold" takes it back to what it opened on.
  const expand =
    isHunk &&
    tool("", () => {
      st.all = visible() !== null;
      if (!st.all) st.more.clear();
      update();
    });
  // A new or a deleted file is one hunk: there is no file around it, "the whole piece" is the whole file.
  const lone = piece.status === "added" || piece.status === "deleted";
  const around = isHunk && !lone && tool(t("cr.around"), () => moreFile(false), t("cr.aroundTitle", STEP));
  const whole = isHunk && !lone && tool(t("cr.whole"), () => moreFile(true));
  const toggle = h("button.cr-tools-toggle", {
    type: "button", "aria-label": t("cr.tools"), "aria-expanded": "false",
    onclick: () => toggle.setAttribute("aria-expanded", String(toggle.getAttribute("aria-expanded") !== "true")),
  }, iconEl("chevron"));
  const tests =
    listed &&
    h(
      "div.cr-tests",
      {},
      h("b", {}, t("cr.tests", names.length)),
      h("ol", {}, names.map((x, k) => h("li", {}, h("button", { type: "button", onclick: () => showTest(k) }, x.name)))),
    );
  const el = h(
    "div.cr-hunk",
    { dataset: { hunk: piece.id } },
    h(
      "div.cr-hunk-bar",
      {},
      h("span.cr-path", {}, piece.oldFile && piece.oldFile !== piece.file ? [h("s", {}, piece.oldFile), " → "] : null, piece.file),
      piece.test && h("span.badge.cr-test", {}, t("cr.test")),
      STATUS[piece.status] && h("span.badge", {}, t(STATUS[piece.status])),
      piece.modes && h("span.badge", {}, t("cr.modes", piece.modes[0], piece.modes[1])),
      toggle,
      h("span.cr-at", { title: where(piece) }, where(piece)),
      h("span.cr-tools", {}, expand, around, whole, tool(t("cr.askHunk"), () => s.compose({ hunk: piece.id, kind: "question" }), t("cr.askTitle")), tool([iconEl("chat"), t("cr.commentHunk")], () => s.compose({ hunk: piece.id, kind: "fix" }), t("cr.commentTitle"))),
    ),
    h("div.cr-hunk-notes"),
    tests,
    isHunk ? h("table.cr-diff", {}, h("colgroup", {}, h("col.n"), h("col.n"), h("col.s"), h("col")), tbody) : h("p.cr-plain", {}, t(PLAIN[piece.kind] || "cr.plain.empty")),
  );

  // "⋯ 140 lines": the folded lines a to b, with what shows more of them.
  function gapRow(a, b) {
    const count = b - a + 1;
    const show = (from, to, hold) => () => (fill(st.more, from, to, n), update(hold));
    const below = b + 1 < n ? lineKey(lines[b + 1]) : "";
    const acts =
      count <= STEP
        ? [tool(t("cr.gapShow", count), show(a, b))]
        : [
            a > 0 && tool(t("cr.gapDown", STEP), show(a, a + STEP - 1, below), t("cr.gapDownTitle")),
            b < n - 1 && tool(t("cr.gapUp", STEP), show(b - STEP + 1, b), t("cr.gapUpTitle")),
            a === 0 && b === n - 1 && tool(t("cr.gapFirst", STEP), show(0, STEP - 1)),
            tool(t("cr.gapAll", count), show(a, b)),
          ];
    return h("tr.cr-gap", { dataset: { from: a, to: b } }, h("td", { colspan: 4 }, h("div.cr-gap-in", {}, h("span.cr-gap-n", {}, t("cr.gap", count)), acts)));
  }
  // The row over a key place: why the agent named it, and the two things to do about it. A question or
  // a comment made here sits on the place's first line.
  const onPlace = (sp, kind, owner = piece.id, source = lines) => () => compose({ hunk: owner, line: source[sp.at].n, side: "new", kind });
  const placeRow = (sp, owner = piece.id, source = lines) =>
    h(
      `tr.cr-place${sp.place.kind ? `.kind-${sp.place.kind}` : ""}`,
      { dataset: { focus: sp.place.key } },
      h(
        "td",
        { colspan: 4 },
        h(
          "div.cr-place-in",
          {},
          sp.place.kind === "decision" && sp.place.question && renderDecision(s, { ...sp.place, chapter: sp.place.key.slice(0, sp.place.key.lastIndexOf(":")) }),
          sp.place.kind && h("span.cr-kind", {}, t(`cr.placeKind.${sp.place.kind}`)),
          h("span.cr-place-note", { html: mdInline(sp.place.note || t("cr.placeNoNote")) }),
          h("span.cr-place-acts", {}, tool(t("cr.askHunk"), onPlace(sp, "question", owner, source), t("cr.askTitle")), tool(t("cr.commentHunk"), onPlace(sp, "fix", owner, source), t("cr.commentTitle"))),
        ),
      ),
    );

  const resolutionRows = (owner, line) => s.resolutionsOf(owner)
    .filter(row => keyOf(row.anchor) === lineKey(line)).map(row => resolutionMark(s, row));

  function rows() {
    const vis = visible();
    const out = [];
    for (let i = 0; i < n; ) {
      if (vis && !vis.has(i)) {
        let j = i;
        while (j < n && !vis.has(j)) j++;
        out.push(gapRow(i, j - 1));
        i = j;
        continue;
      }
      for (const sp of spans) if (sp.first === i) out.push(placeRow(sp));
      out.push(...resolutionRows(piece.id, lines[i]));
      out.push(lineRow(lines[i], inPlace.get(i), painted[i], piece.id, marks.get(i)));
      if (lines[i].noeol) out.push(eolRow());
      i++;
    }
    const above = st.file && st.above ? st.file.before.slice(-st.above) : [];
    const below = st.file && st.below ? st.file.after.slice(0, st.below) : [];
    const sources = new Map();
    for (const l of [...(st.file?.before ?? []), ...(st.file?.after ?? [])]) {
      if (!l.owner) continue;
      if (!sources.has(l.owner)) sources.set(l.owner, []);
      sources.get(l.owner).push(l);
    }
    const neighbourPlaces = new Map([...sources].map(([owner, source]) => [owner, s.focusOf(owner).map(p => spanOf(source, p)).filter(Boolean)]));
    const neighbours = (list) => list.flatMap((l) => {
      if (!l.owner) return [farRow(l)];
      const source = sources.get(l.owner);
      const places = neighbourPlaces.get(l.owner);
      const i = source.indexOf(l);
      const row = lineRow(l, undefined, l.code, l.owner, l.mark);
      row.classList.add("far");
      const focus = places.find(sp => i >= sp.first && i <= sp.last);
      if (focus) { row.classList.add("focus"); if (focus.place.kind) row.classList.add(`kind-${focus.place.kind}`); }
      return [...places.filter(sp => sp.first === i).map(sp => placeRow(sp, l.owner, source)), ...resolutionRows(l.owner, l), row, ...(l.noeol ? [eolRow()] : [])];
    });
    return [...neighbours(above), ...out, ...neighbours(below)];
  }

  // Draws the lines again. hold: the key of a line that should stay where it is on the screen.
  function update(hold) {
    const typing = s.box?.contains(document.activeElement);
    const at = (key) => (key ? tbody.querySelector(`tr.cr-line[data-key="${key}"]`)?.getBoundingClientRect().top : undefined);
    const top = at(hold);
    const focused = document.activeElement?.closest?.("tr.cr-line");
    const keep = focused && tbody.contains(focused) ? rowId(focused) : "";
    tbody.replaceChildren(...rows());
    setTab(keep || st.tab);
    if (keep) lineOf(keep)?.focus({ preventScroll: true });
    const vis = visible();
    if (expand) {
      expand.hidden = base.size >= n || s.full || st.above === Infinity;
      expand.textContent = t(vis ? (lone ? "cr.whole" : "cr.pieceAll") : "cr.pieceFold");
    }
    if (whole) {
      const far = st.file ? st.file.before.length + st.file.after.length : -1;
      around.hidden = st.above === Infinity || far === 0 || (far > 0 && st.above >= st.file.before.length && st.below >= st.file.after.length);
      whole.textContent = t(st.above === Infinity ? "cr.wholeBack" : "cr.whole");
      el.classList.toggle("whole", st.above === Infinity);
    }
    if (tests) tests.hidden = !vis;
    paintNotes(s, el, piece);
    if (typing) s.box.focusText();
    const now = at(hold);
    if (top !== undefined && now !== undefined && now !== top) scrollBy({ top: now - top, behavior: "instant" });
  }

  // More of the file around the piece: 20 lines each way, or all of it; "Only the change" takes it back.
  async function moreFile(all) {
    if (st.busy) return;
    const first = tbody.querySelector("tr.cr-line")?.dataset.key;
    if (all && st.above === Infinity) {
      st.above = st.below = 0;
      return update(first);
    }
    if (!st.file) {
      const side = piece.status === "deleted" ? "old" : "new";
      st.busy = true;
      let file;
      try {
        file = await reviewFile(s.id, side === "old" ? piece.oldFile || piece.file : piece.file, side);
      } catch (error) {
        if (error.status !== 403) return toast(t("cr.wholeFailed"));
        if (!el.querySelector(".cr-file-access")) {
          el.querySelector(".cr-hunk-bar").after(h("p.cr-plain.cr-file-access", { role: "status" }, t("cr.wholeAccess", s.id)));
        }
        return;
      } finally {
        st.busy = false;
      }
      if (!file || file.binary || typeof file.text !== "string") return toast(t("cr.wholeFailed"));
      el.querySelector(".cr-file-access")?.remove();
      st.file = layFile(file, piece);
    }
    if (all) st.above = st.below = Infinity;
    else [st.above, st.below] = [st.above + STEP, st.below + STEP];
    update(first);
  }

  function showTest(k) {
    fill(st.more, names[k].i, (names[k + 1]?.i ?? n) - 1, n);
    update();
    tbody.querySelector(`tr.cr-line[data-key="${lineKey(lines[names[k].i])}"]`)?.scrollIntoView({ block: "center" });
  }

  const onLine = (row) => {
    const [side, line] = row.dataset.key.split(":");
    compose({ hunk: row.dataset.owner, line: Number(line), side, kind: "fix" });
  };
  tbody.addEventListener("click", (e) => {
    const row = e.target.closest("tr.cr-line");
    // A click that ends a text selection is a selection, not a comment.
    if (!row || String(getSelection())) return;
    onLine(row);
  });
  // The same without a mouse: Tab lands on one line of the piece, the arrows walk its lines, Enter or
  // Space opens the box on the line in focus.
  const rowId = (row) => `${row.dataset.owner}/${row.dataset.key}`;
  const lineOf = (id) => [...tbody.querySelectorAll("tr.cr-line")].find((row) => rowId(row) === id);
  function setTab(id) {
    const all = [...tbody.querySelectorAll("tr.cr-line")];
    const at = all.find((row) => rowId(row) === id) || all[0];
    for (const row of all) row.tabIndex = row === at ? 0 : -1;
    st.tab = at ? rowId(at) : "";
  }
  tbody.addEventListener("focusin", (e) => e.target.matches?.("tr.cr-line") && setTab(rowId(e.target)));
  tbody.addEventListener("keydown", (e) => {
    const row = e.target;
    if (!row.matches?.("tr.cr-line") || e.metaKey || e.ctrlKey || e.altKey) return;
    if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      st.back = rowId(row);
      return onLine(row);
    }
    const all = [...tbody.querySelectorAll("tr.cr-line")];
    const to = { ArrowDown: all[all.indexOf(row) + 1], ArrowUp: all[all.indexOf(row) - 1], Home: all[0], End: all.at(-1) }[e.key];
    if (!(e.key in { ArrowDown: 1, ArrowUp: 1, Home: 1, End: 1 })) return;
    e.preventDefault();
    if (!to) return;
    to.focus({ preventScroll: true });
    s.reveal(to);
  });

  s.exposure ??= createExposure(s.id);
  function exposedState(owner, changed, bottom) {
    const rows = [...tbody.querySelectorAll(`tr.cr-line.add[data-owner="${owner}"], tr.cr-line.del[data-owner="${owner}"]`)];
    // A whole-file host can intersect the viewport while another owner's rows are far below it.
    const visible = [];
    for (const row of rows) {
      const rect = row.getBoundingClientRect();
      if (rect.bottom > 0 && rect.top < bottom && rect.right > 0 && rect.left < innerWidth) visible.push(row.dataset.key);
    }
    return s.exposure.observe(owner, visible, changed);
  }
  function coverageState(bottom) {
    if (!isHunk) return "opened";
    const changed = lines.filter((l) => l.t === "add" || l.t === "del").length;
    // Count exposed rows: a full-diff request can be pending while s.full is already true.
    return exposedState(piece.id, changed, bottom);
  }
  el.coveragePieces = bottom => {
    const result = { [piece.id]: coverageState(bottom) };
    for (const owner of new Set([...(st.file?.before ?? []), ...(st.file?.after ?? [])].map(l => l.owner).filter(Boolean))) {
      const all = [...st.file.before, ...st.file.after].filter(l => l.owner === owner && l.t !== "ctx").length;
      result[owner] = exposedState(owner, all, bottom);
    }
    return result;
  };
  el.unfold = () => { st.all = true; update(); };
  el.update = update;
  // What was said changed: the notes are laid again, and a line that got one while folded is unfolded.
  el.paint = () => {
    const vis = isHunk && visible();
    const hidden = vis && [...s.notesOf(piece.id).map(keyOf), s.draft?.hunk === piece.id ? keyOf(s.draft) : ""].some((key) => index.has(key) && !tbody.querySelector(`tr.cr-line[data-key="${key}"]`));
    if (hidden) update();
    else paintNotes(s, el, piece);
    // The box opened by key is gone: the line it was opened from has the focus again.
    if (st.back && (s.draft?.view || s.draft?.hunk) !== piece.id) {
      const row = lineOf(st.back);
      st.back = "";
      if (row && (document.activeElement === document.body || !document.activeElement)) row.focus({ preventScroll: true });
    }
  };
  // Is there something here the reader was not shown: folded lines.
  el.folded = () => isHunk && visible() !== null;
  if (isHunk) update();
  else paintNotes(s, el, piece);
  return el;
}

// ---- what was said on the piece
function saved(s, c) {
  const question = c.kind === "question";
  const line = Number.isInteger(c.line) ? t(c.side === "old" ? "cr.onOldLine" : "cr.onLine", c.line) : t("cr.onHunk");
  return h(
    `div.cr-cm.${c.kind}`,
    { dataset: { cm: c.id } },
    h(
      "div.cr-cm-top",
      {},
      h(`span.cr-kind.${c.kind}`, {}, t(`cr.kind.${c.kind}`)),
      h("span.who", {}, line),
      h("span.spacer"),
      !question && h("button", { type: "button", onclick: () => s.compose({ hunk: c.hunk, line: c.line, side: c.side, kind: c.kind, text: c.text, edit: c.id }) }, t("cr.edit")),
      !question && h("button", { type: "button", onclick: () => s.remove(c.id) }, t("cr.remove")),
    ),
    h("p.cr-cm-text", {}, c.text),
    question &&
      (c.reply
        ? h("div.cr-reply", {}, h("span.from", {}, t("cr.agent")), h("div.cr-md", { html: md(c.reply) }), issueCards(c))
        : h("div.cr-reply.pending", {}, t(s.listening ? "cr.replyWait" : "cr.replyAway"))),
  );
}

// The box: the kind, the words, send. One is open at a time (s.draft); it keeps its node, so a repaint
// around it does not take the caret.
export function composer(s) {
  const d = s.draft;
  const text = h("textarea", { rows: 2, "aria-label": t("cr.composeLabel"), placeholder: t(`cr.ph.${d.kind}`) });
  text.value = d.text || "";
  const send = h("button.btn.primary.cr-sm", { type: "button", onclick: () => s.send() });
  const hint = h("span.cr-hint");
  // A saved comment stays a comment: a question is a different thing, sent the moment it is asked.
  const kinds = d.edit ? KINDS.filter((k) => k !== "question") : KINDS;
  const seg = h(
    "div.cr-seg",
    { role: "group", "aria-label": t("cr.kindLabel") },
    kinds.map((k) => h("button", { type: "button", dataset: { kind: k }, onclick: () => pick(k) }, t(`cr.kind.${k}`))),
  );
  function pick(kind) {
    d.kind = kind;
    slideSelection(seg, () => {
      for (const b of seg.children) b.setAttribute("aria-pressed", String(b.dataset.kind === kind));
    });
    text.placeholder = t(`cr.ph.${kind}`);
    send.textContent = t(d.edit ? "cr.save" : kind === "question" ? "cr.sendAsk" : "cr.add");
    hint.textContent = t(kind === "question" ? (s.listening ? "cr.hintAsk" : "cr.hintAskAway") : "cr.hintKeep");
    s.persist();
  }
  text.addEventListener("input", () => {
    d.text = text.value;
    s.persist();
  });
  text.addEventListener("keydown", (e) => {
    // ⌘↵ here sends the comment; on the page it opens the verdict.
    if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
      e.preventDefault();
      e.stopPropagation();
      s.send();
    } else if (e.key === "Escape" && !text.value.trim()) {
      e.stopPropagation();
      s.closeDraft();
    }
  });
  const where = Number.isInteger(d.line) ? t(d.side === "old" ? "cr.onOldLine" : "cr.onLine", d.line) : t("cr.onHunk");
  const el = h("div.cr-compose", {}, h("div.row", {}, seg, h("span.cr-hint", {}, where)), text, h("div.row", {}, send, h("button.btn.ghost.cr-sm", { type: "button", onclick: () => s.closeDraft() }, t("cr.cancel")), hint));
  pick(d.kind);
  el.focusText = () => text.focus({ preventScroll: true });
  el.pick = pick;
  return el;
}

// Lays the piece's comments, questions and the open box under their lines (or under the bar, for the
// ones about the piece as a whole). Rows it made before are reused, so the box is never rebuilt.
export function paintNotes(s, el, piece) {
  const tbody = el.querySelector("tbody");
  const owners = new Set([piece.id, ...[...(tbody?.querySelectorAll("tr.cr-line") ?? [])].map(r => r.dataset.owner)]);
  const said = [...owners].flatMap(id => s.notesOf(id).filter(c => id === piece.id || Number.isInteger(c.line)));
  const d = (s.draft?.view || s.draft?.hunk) === piece.id ? s.draft : null;
  const address = (owner, key) => key ? `${owner}/${key}` : "";
  const groups = new Map();
  const group = (key) => groups.get(key) || groups.set(key, { list: [], box: false }).get(key);
  for (const c of said) if (c.id !== d?.edit) group(address(c.hunk, keyOf(c))).list.push(c);
  if (d) group(address(d.hunk, keyOf(d))).box = true;

  const rows = new Map([...(tbody?.querySelectorAll("tr.cr-line") ?? [])].map((r) => [address(r.dataset.owner, r.dataset.key), r]));
  for (const id of owners) for (const f of s.findingsOf(id)) {
    const key = address(id, keyOf(f.anchor));
    if (rows.has(key)) (group(key).findings ??= []).push(f);
  }
  // A comment whose line is not on screen falls back to the piece's own notes.
  for (const [key, g] of [...groups]) {
    if (!key || rows.has(key)) continue;
    const top = group("");
    top.list.push(...g.list.filter(c => c.hunk === piece.id));
    top.box ||= g.box;
    groups.delete(key);
  }

  const lay = (cell, g) => {
    const list = cell.querySelector(".cr-list");
    const before = new Map(Array.from(list.children, node => [node.dataset.cm, node]));
    const items = g.list.map(c => {
      const signature = JSON.stringify([c.kind, c.text, c.reply, c.issueRefs, c.kind === "question" && !c.reply && s.listening]);
      const old = before.get(c.id);
      if (old?.signature === signature) return old;
      const node = saved({ ...s, compose: (d) => s.compose({ ...d, view: piece.id }) }, c);
      node.signature = signature;
      return node;
    });
    if (items.length !== before.size || items.some((node, i) => node !== list.children[i])) {
      list.replaceChildren(...items);
      for (const node of items) {
        const id = node.dataset.cm;
        const fresh = s.arrivingComments?.has(id) ? node : s.arrivingReplies?.has(id) ? node.querySelector(".cr-reply") : null;
        play(fresh, [{ opacity: .48, translate: "0 3px" }, { opacity: 1, translate: "0 0" }], { duration: 200 });
      }
    }
    const thread = cell.querySelector(".cr-findings");
    const ids = (g.findings ?? []).map(f => f.id);
    if (ids.length !== thread.children.length || ids.some((id, i) => thread.children[i]?.dataset.finding !== id)) {
      thread.replaceChildren(...(g.findings ?? []).map(f => renderFinding(s, f)));
    }
    for (const finding of thread.children) finding.paint();
    const slot = cell.querySelector(".cr-slot");
    if (g.box) {
      if (s.box.parentNode !== slot) slot.replaceChildren(s.box);
    } else if (slot.firstChild) slot.replaceChildren();
  };
  const cellOf = (host) => {
    if (!host.querySelector(".cr-list")) host.append(h("div.cr-list"), h("div.cr-findings"), h("div.cr-slot"));
    return host;
  };

  const top = el.querySelector(".cr-hunk-notes");
  const g0 = groups.get("");
  if (g0) lay(cellOf(top), g0);
  else top.replaceChildren();

  for (const note of [...(tbody?.querySelectorAll("tr.cr-note") ?? [])]) if (!groups.has(note.dataset.address) || !rows.has(note.dataset.address)) note.remove();
  for (const [key, g] of groups) {
    if (!key) continue;
    const row = rows.get(key);
    let note = row.nextElementSibling;
    // The "no newline" mark belongs to the line: the note goes under it.
    if (note?.classList.contains("eol")) note = note.nextElementSibling;
    if (!note?.classList.contains("cr-note") || note.dataset.address !== key) {
      const after = row.nextElementSibling?.classList.contains("eol") ? row.nextElementSibling : row;
      note = h("tr.cr-note", { dataset: { key: row.dataset.key, address: key } }, h("td", { colspan: 4 }));
      after.after(note);
    }
    lay(cellOf(note.firstChild), g);
  }
}
