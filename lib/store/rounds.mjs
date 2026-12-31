// rounds.mjs — the decision rounds of one decide home, kept on disk. Every round
// is a directory in its project's data dir (meta.json, spec.json, raw.json,
// events.jsonl, files/, answers.json once sent) and its state in memory is a
// replay of the log (state.mjs). Every change is built from the current state,
// appended to the log, and only then applied and announced through `on.*`; an
// append that fails is status 507 and changes nothing. A store started on the
// same home loads every round that is open or whose answers the agent has not
// acknowledged; any other round is read from disk when it is asked for. No
// timer ends a round.

import { checkedReport, requestFor } from "../visual/recheck.mjs";
import { snapshotEvidence, publishVisual } from "../visual/evidence.mjs";
import { visualChange, visualVerdict } from "../visual/state.mjs";
import { checkedThreadReply, threadResult, threadView } from "./thread.mjs";
import { threadDigest } from "../answers.mjs";
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmdirSync, rmSync, writeFileSync } from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve } from "node:path";
import { answerIssues } from "../../ui/js/issues/model.js";
import { digest, emptyAnswer, finalizeAnswers, isCounted, isVisible } from "../../ui/js/logic.js";
import { ANSWERS_FORMAT } from "../migrate.mjs";
import { estimateMinutes, fitBudget } from "../spec.mjs";
import { batchDigest, briefMarkdown, deckStats, finalDigest, liveCards, normalizeBrief, normalizePatch, NOTE_MAX, sideLabel } from "../swipe.mjs";
import { openLog } from "./log.mjs";
import { checkSubmissions, checkTask, hasHistory } from "../task-flow.mjs";
import { openProject } from "../project.mjs";
import { checkedCatalogue, issueOps } from "./issue-ops.mjs";
import { validatePatch } from "./patch.mjs";
import { specFromView, viewOf as roundView } from "./view.mjs";
import { knobsPreviews, knobsValuesNow, knobsWords, resolveKnobsOps } from "./knobs-store.mjs";
import { apply, batchPayload, batchReady, liveDue, pendingAnswers, deeperPayload, dialogEntry, FLAG_VALUES, patchOf, pendingEntries, pendingItems, publicDialog as dialogOf, replay, swipePayload, swipeView as viewOf } from "./state.mjs";
import { deckView, pushAsPatch, stackCards } from "./state.mjs";
import { COMMENT_KINDS, reviewView as reviewOf } from "./state.mjs";
import { readReceipt, checkedReport as checkResultReport } from "../receipt.mjs";
import { readEffective } from "../settings.mjs";
import { reviewerRequirement, reviewerIssues } from "../review/reviewers.mjs";
import { workingSnapshot, workingNewer } from "../review/working-tree.mjs";
import { fileAt, resolveCommit } from "../git.mjs";
import { markedResolutions } from "../review/resolved.mjs";
import { outdatedNotice, reviewDigest, reviewResult as buildReviewResult } from "../review/digest.mjs";
import { buildReview, groupPieces, lineOf, loadSnapshot, reviewIndex, saveSnapshot } from "../review/snapshot.mjs";

export const LIVE_COUNT = 3; // a live questions round: a batch after this many new answers
export const LIVE_PAUSE_MS = 20_000; // or after this long without a change
export const WAIT_MS = 240_000; // under undici's 300 s headers timeout
// Agents re-call wait in a loop (Codex every ~75 s); a gap shorter than this still counts as listening.
export const LISTEN_GRACE_MS = 90_000;
const HISTORY = 30;
const ASK_MAX = 4000;
// One question's answer as the page keeps it, serialized; a note; a revisit condition or a flag's note.
export const ANSWER_MAX = 256 * 1024;
const NOTE_TEXT_MAX = 8000;
const REVISIT_MAX = 1000;
// A round with no agent listening for this long goes to the inbox's "older" group.
export const OLDER_MS = 24 * 60 * 60_000;
// Round ids keep the 2.x shape: the project's round number in base 36, a dash, six hex digits.
export const ROUND_ID = /^([0-9a-z]+)-[0-9a-f]{6}$/;
const FINAL = new Set(["answered", "cancelled"]);
const FINAL_KINDS = new Set(["final", "cancel"]);
// The answers file next to a spec file may be replaced when it is missing, torn, or an older round's.
const REPLACEABLE = new Set(["missing", "torn", "older"]);
const numberOf = (id) => parseInt(ROUND_ID.exec(id)?.[1] ?? "0", 36);

export const roundDir = (dataDir, id) => join(dataDir, "rounds", id);

const refuse = (message, status = 400) => Object.assign(new Error(message), { status });
const diskError = (err) => Object.assign(new Error(`the round could not be saved: ${err.message}`), { status: 507, cause: err });
const hex = (n) => randomBytes(n).toString("hex");
const pretty = (value) => JSON.stringify(value, null, 2);
const isInside = (parent, child) => {
  const rel = relative(parent, child);
  return Boolean(rel) && !rel.startsWith("..") && !isAbsolute(rel);
};
const entries = (dir) => {
  try {
    return readdirSync(dir, { withFileTypes: true });
  } catch {
    return [];
  }
};

// Temp file + rename: a reader sees the old file or the new one, never half of one. The temp file
// sits beside the target with a leading dot and is removed when the write or the rename fails.
// A round's own files are the user's only (PRIVATE); a copy next to the spec file gets the usual mode.
const PRIVATE = 0o600;
function writeAtomic(file, text, mode) {
  const tmp = join(dirname(file), `.${basename(file)}.${process.pid}-${hex(3)}.tmp`);
  try {
    writeFileSync(tmp, text, mode === undefined ? undefined : { mode });
    renameSync(tmp, file);
  } catch (err) {
    rmSync(tmp, { force: true });
    throw err;
  }
}

// home: the decide home (DECIDE_HOME); rounds live under <home>/projects/*/rounds/<id>/.
// on: { change(), dialog(round, entry?), deck(round, info?), finish(round, result), round(round, {seq, prev, patch}) },
// all optional. `round` follows every answer, note and flag: prev is the seq of the change before it.
// Test seams, not features: `now` replaces the clock, `warn` gets the one-line notes load writes
// to stderr, `logFs` is handed to every event log (openLog's fault-injection seam).
export function createStore({ home, roots, on = {}, listenGraceMs = LISTEN_GRACE_MS, now = Date.now, warn = (line) => process.stderr.write(`${line}\n`), logFs } = {}) {
  home = resolve(home);
  const recs = new Map(); // round id → record (internal)
  const handles = new WeakMap(); // public round → record
  const openLogAt = (dir) => openLog(join(dir, "events.jsonl"), logFs ? { fs: logFs } : undefined);

  // A callback that throws must not leave a saved change half announced.
  function tell(name, ...args) {
    if (typeof on[name] !== "function") return;
    try {
      on[name](...args);
    } catch (err) {
      warn(`decide: on.${name} failed: ${err.message}`);
    }
  }

  function recOf(round) {
    const rec = round && handles.get(round);
    if (!rec) throw refuse("unknown round", 404);
    return rec;
  }

  // A log that failed on an earlier write is reopened before anything is built from the state, so a
  // line it could not roll back is applied first. Every method that writes starts here, and so does
  // `next`. When that line ended the round (sent, imported, cancelled, dismissed), the end of the round
  // runs now, once: the failed call that appended it threw before it got there.
  function sync(rec) {
    if (!rec.logFailed) return;
    const before = rec.state.status;
    try {
      reopen(rec);
    } catch (err) {
      throw diskError(err);
    }
    if (before === "pending" && rec.state.status !== "pending") ended(rec);
  }

  function openOnly(rec) {
    if (rec.state.status !== "pending") throw refuse(`round is ${rec.state.status}`, 409);
  }

  // ---- the log: append, then apply

  // Callers reopen a failed log through sync first; a log still failed here refuses with 507.
  function append(rec, type, data) {
    let event;
    try {
      if (rec.logFailed) throw Object.assign(new Error("the log failed on an earlier write and could not be reopened"), { code: "ELOGFAILED" });
      event = rec.log.append(type, data);
    } catch (err) {
      rec.logFailed = true;
      throw diskError(err);
    }
    rec.state = apply(rec.state, event);
    return event;
  }

  // A log that failed refuses appends until it is reopened. Reopening reads what is really on
  // disk: a line the log could not roll back is the truth and is applied.
  function reopen(rec) {
    try {
      rec.log.close();
    } catch {}
    const log = openLogAt(rec.dir);
    if (log.last() < rec.state.lastSeq) throw Object.assign(new Error("events.jsonl lost events"), { code: "ELOGLOST" });
    for (const e of log.read(rec.state.lastSeq)) rec.state = apply(rec.state, e);
    rec.log = log;
    rec.logFailed = false;
  }

  // ---- what the page sees

  const publishSide = (n) => (n && typeof n === "object" ? roots.publishNode(n) : n);
  const publishCard = (c) => ({ ...roots.publishNode(c), left: publishSide(c.left), right: publishSide(c.right) });

  const publishDeck = (deck) => ({ ...deck, cards: deck.cards.map(publishCard) });

  // Publishes for the round. A round read from disk that is not open (rec.quiet) gives everything back at
  // once: its view still names URLs, and they are not served. The page shows such a round's result only.
  function owned(rec, fn) {
    const out = roots.within(rec.id, fn);
    if (rec.quiet && rec.meta.mode !== "visual") roots.release(rec.id);
    return out;
  }

  // spec.json and the events keep local paths; the page gets served URLs, published once per deck.
  // Everything published for a round is owned by it, so a round that is no longer open gives its files back.
  function published(rec) {
    // A review's spec names no file of its own: there is nothing to publish.
    if (rec.meta.mode === "review") return rec.spec;
    if (rec.meta.mode === "visual") return owned(rec, () => rec.specPub ??= publishVisual(rec.spec, path => roots.publishFile(path)));
    return owned(rec, () => {
      if (rec.meta.mode !== "swipe") return (rec.specPub ??= roots.publish(rec.spec));
      const { deck } = rec.state.swipe;
      if (rec.deckRef !== deck) {
        rec.deckPub = publishDeck(deck);
        rec.deckRef = deck;
      }
      return rec.deckPub;
    });
  }

  const threadOut = (rec) => owned(rec, () => structuredClone(threadView(rec.state)).map((m) => m.media ? { ...m, media: roots.publishNode(m.media) } : m));
  const dialogOut = (rec) => owned(rec, () => structuredClone(dialogOf(rec.state)).map((d) => (d.reply ? { ...d, reply: roots.publishNode(d.reply) } : d)));
  const hasPatches = (rec) => rec.state.trail.some((e) => e.type === "patch");

  function answersInBudget(rec, answers) {
    if (!rec.spec.leftOut?.length) return answers;
    const omitted = new Set(rec.spec.leftOut.map((q) => q.id));
    return Object.fromEntries(Object.entries(answers).filter(([id]) => !omitted.has(id)));
  }

  // The opening spec stays on disk for replay. Read the patched questions for
  // both sides of the round, including rounds without a tracker catalogue.
  function questionSpec(rec, view) {
    const spec = rec.state.issues ? { ...rec.spec, issues: rec.state.issues } : rec.spec;
    if (!hasPatches(rec)) return spec;
    return specFromView(spec, view ?? viewRec(rec));
  }

  // What a question to the agent may be about: a question, a card, or in a review a piece of the diff or a chapter.
  const itemsOf = (rec) => (rec.meta.mode === "swipe" ? rec.state.swipe.deck.cards : rec.meta.mode === "review" ? rec.review.items : rec.meta.mode === "visual" ? rec.spec.tasks : questionSpec(rec).questions);
  // How many things the round asks the user to go through: questions, cards, or a review's chapters.
  function countOf(rec) {
    if (rec.meta.mode === "review") return rec.spec.chapters.length;
    if (rec.meta.mode === "questions") return progressOf(rec).total;
    return itemsOf(rec).length;
  }
  const finalItem = (state) => state.outbox.findLast((i) => FINAL_KINDS.has(i.kind)) ?? null;

  function delivered(rec) {
    const item = finalItem(rec.state);
    return Boolean(item) && rec.state.acked >= item.seq;
  }

  const listeningRec = (rec) => rec.held !== null || now() - rec.lastWaiter < listenGraceMs;

  function handle(rec) {
    const { meta, dir } = rec;
    return Object.freeze({
      id: meta.id,
      mode: meta.mode,
      project: meta.project,
      top: meta.top || meta.project,
      dataDir: dirname(dirname(dir)),
      dir,
      source: meta.source,
      specFile: meta.specFile,
      outPath: meta.outPath,
      live: meta.live,
      createdAt: Date.parse(meta.createdAt),
      answersFile: join(dir, "answers.json"),
      // Read-only: the store replaces it, nobody changes it.
      get state() {
        return rec.state;
      },
      get status() {
        return rec.state.status;
      },
      get title() {
        return rec.state.title;
      },
      get draft() {
        const { draft } = rec.state;
        return structuredClone(draft?.answers && typeof draft.answers === "object" && !Array.isArray(draft.answers)
          ? { ...draft, answers: answersInBudget(rec, draft.answers) } : draft);
      },
      get answers() {
        return structuredClone(answersInBudget(rec, rec.state.answers));
      },
      get notes() {
        return structuredClone(rec.state.notes);
      },
      get flags() {
        return structuredClone(rec.state.flags);
      },
      get seq() {
        return rec.state.lastSeq;
      },
      get result() {
        return structuredClone(rec.state.result);
      },
      get dialog() {
        return dialogOut(rec);
      },
      get spec() {
        const spec = published(rec);
        return structuredClone(rec.state.issues ? { ...spec, issues: rec.state.issues } : spec);
      },
      get report() {
        return rec.receipt?.report && structuredClone(rec.receipt.report);
      },
      get delivered() {
        return delivered(rec);
      },
    });
  }

  // The round's own publish: create tried one under another owner, to refuse a spec that cannot be shown.
  // fromDisk: read back by load or get, not created now.
  function register(dir, meta, spec, log, lastWaiter, fromDisk = false) {
    const state = replay({ id: meta.id, mode: meta.mode, title: meta.title }, spec, log.read());
    const swipe = meta.mode === "swipe";
    // Read from disk and not open: its files are not served again (see owned).
    const quiet = fromDisk && state.status !== "pending";
    const rec = { id: meta.id, dir, meta, spec, log, logFailed: false, state, held: null, idle: false, lastWaiter, specPub: null, deckRef: null, deckPub: null, saved: null, quiet, review: null };
    if (delivered(rec)) rec.receipt = readReceipt(dir);
    // A review is read against the snapshot in its folder, laid out by the spec the same way every time.
    if (meta.mode === "review") {
      rec.review = snapshotState(spec, loadSnapshot(dir));
    }
    // Earlier refits could leave an estimate for a different list of questions.
    if (fromDisk && meta.mode === "questions" && spec.budget > 0 && spec.leftOut?.length) {
      spec.estimateMin = estimateMinutes(questionSpec(rec).questions);
    }
    if (!(quiet && meta.mode === "visual")) published(rec); // closed visual captures publish on explicit access
    rec.round = handle(rec);
    recs.set(meta.id, rec);
    handles.set(rec.round, rec);
    return rec;
  }

  // ---- disk: create, load, get

  function nextNumber(parent) {
    let max = 0;
    for (const e of entries(parent)) {
      const m = e.isDirectory() && ROUND_ID.exec(e.name);
      if (m) max = Math.max(max, parseInt(m[1], 36));
    }
    return max + 1;
  }

  // snapshot: a review round's { meta, patch } (review/snapshot.mjs takeSnapshot), saved in the round's folder.
  function create({ project, spec, raw, outPath = "", source = "", specFile = "", live = false, mode = "questions", snapshot = null, specDir = "" } = {}) {
    const dataDir = typeof project?.dataDir === "string" ? resolve(project.dataDir) : "";
    if (!dataDir || !isInside(home, dataDir)) throw refuse("the project's data dir is not inside the decide home");
    const swipe = mode === "swipe";
    const review = mode === "review";
    const visual = mode === "visual";
    if (spec?.browse !== undefined && typeof spec.browse !== "boolean") throw refuse("browse must be true or false");
    if (spec?.browse === true) {
      if (mode !== "questions" || !spec.issues?.length || (spec.questions !== undefined && (!Array.isArray(spec.questions) || spec.questions.length))) throw refuse("browse needs issues and no questions");
      spec = { ...spec, questions: [] };
    } else if (!(visual ? spec?.tasks?.length : swipe ? spec?.cards?.length : review ? spec?.chapters?.length : spec?.questions?.length)) throw refuse("spec and outPath required");
    if (review && !(snapshot?.meta && typeof snapshot.patch === "string")) throw refuse("a review round needs its snapshot");
    // What load will read back, so a replay from disk equals the state in memory.
    const prepared = structuredClone(checkedCatalogue(spec));
    checkTask(project, prepared, mode, { loadPrevious: get });
    const specText = JSON.stringify(prepared);
    // Whatever cannot be published cannot be shown: refuse it before anything is on disk.
    try {
      if (!review && !visual) roots.within("create", () => (swipe ? publishDeck(prepared) : roots.publish(prepared)));
    } catch (err) {
      throw refuse(`the spec cannot be shown: ${err.message}`);
    } finally {
      roots.release("create"); // register() publishes it again under the round's own id
    }
    const parent = join(dataDir, "rounds");
    let id;
    let dir;
    try {
      mkdirSync(parent, { recursive: true, mode: 0o700 });
      for (let n = nextNumber(parent); ; n++) {
        id = `${n.toString(36)}-${hex(3)}`;
        dir = join(parent, id);
        if (recs.has(id)) continue;
        try {
          mkdirSync(dir, { mode: 0o700 });
          break;
        } catch (err) {
          if (err.code !== "EEXIST") throw err;
        }
      }
    } catch (err) {
      throw diskError(err);
    }
    const meta = {
      format: 3,
      id,
      mode: visual ? "visual" : swipe ? "swipe" : review ? "review" : "questions",
      title: String(prepared.title ?? ""),
      project: String(project.root ?? ""),
      top: String(project.top ?? project.root ?? ""),
      source: String(source ?? ""),
      specFile: specFile ? String(specFile) : "",
      outPath: outPath ? String(outPath) : "",
      live: visual || swipe || review || Boolean(live),
      createdAt: new Date(now()).toISOString(),
    };
    let log = null;
    let rec;
    try {
      if (visual) {
        let prev;
        if (prepared.previous) {
          const round = get(prepared.previous);
          if (!round || round.mode !== "visual" || round.dataDir !== dataDir || round.spec.task !== prepared.task || round.result?.verdict !== "return") throw refuse("Follow up a returned visual round from the same project", 422);
          prev = recOf(round);
        }
        snapshotEvidence(prepared, dir, specDir || (specFile ? dirname(specFile) : meta.top), prev);
      }
      writeAtomic(join(dir, "spec.json"), visual ? JSON.stringify(prepared) : specText, PRIVATE);
      writeAtomic(join(dir, "raw.json"), visual ? specText : JSON.stringify(raw ?? null), PRIVATE);
      if (review) saveSnapshot(dir, snapshot, PRIVATE);
      log = openLogAt(dir);
      log.append("opened", {});
      // Last: a directory without meta.json is a round that was never opened, and load passes it by.
      writeAtomic(join(dir, "meta.json"), pretty(meta), PRIVATE);
      rec = register(dir, meta, prepared, log, now());
    } catch (err) {
      try {
        log?.close();
      } catch {}
      recs.delete(id);
      roots.release(id);
      rmSync(dir, { recursive: true, force: true });
      throw err.code ? diskError(err) : err;
    }
    tell("change");
    return rec.round;
  }

  // The round in `dir`, or null: not a round (no meta.json) or broken (one line on stderr).
  function read(dir) {
    const metaFile = join(dir, "meta.json");
    if (!existsSync(metaFile)) return null;
    let log = null;
    try {
      const meta = JSON.parse(readFileSync(metaFile, "utf8"));
      if (meta?.format !== 3 || meta.id !== basename(dir) || !["questions", "swipe", "review", "visual"].includes(meta.mode)) throw new Error("meta.json is not a decide 3 round");
      const spec = JSON.parse(readFileSync(join(dir, "spec.json"), "utf8"));
      if (!Array.isArray(meta.mode === "swipe" ? spec?.cards : meta.mode === "visual" ? spec?.tasks : meta.mode === "review" ? spec?.chapters : spec?.questions)) throw new Error("spec.json has no questions, cards or chapters");
      log = openLogAt(dir);
      const rec = register(dir, meta, spec, log, 0, true);
      repair(rec);
      return rec;
    } catch (err) {
      try {
        log?.close();
      } catch {}
      recs.delete(basename(dir));
      roots.release(basename(dir));
      warn(`decide: skipped round ${dir}: ${err.message}`);
      return null;
    }
  }

  // A server killed after the `sent` append, before the files were written: the event has the
  // result, write them now. answers.json in the round dir always; the copy next to the spec only for a
  // round the agent has not acknowledged, and only over a file that is missing, torn or an older round's.
  function repair(rec) {
    const { status, result } = rec.state;
    if (!FINAL.has(status) || !result) return;
    const out = resultFiles(rec);
    const problems = [];
    if (!existsSync(ownAnswers(rec))) problems.push(writeOwn(rec, out));
    if (copied(rec) && pendingItems(rec.state).length && REPLACEABLE.has(copyOwner(rec))) problems.push(writeCopy(rec, out));
    for (const p of problems.filter(Boolean)) warn(`decide: round ${rec.id}: ${p}`);
  }

  function* roundDirs(only) {
    const projects = join(home, "projects");
    for (const p of entries(projects)) {
      if (!p.isDirectory()) continue;
      const rounds = join(projects, p.name, "rounds");
      // 2.1 inline specs (<stamp>-<slug>.questions.json) share rounds/ as files: left alone.
      for (const r of entries(rounds)) if (r.isDirectory() && ROUND_ID.test(r.name) && (!only || r.name === only)) yield join(rounds, r.name);
    }
  }

  // Rounds that are open or owe the agent their answers; returns how many were loaded.
  function load() {
    let count = 0;
    for (const dir of roundDirs()) {
      if (recs.has(basename(dir))) continue;
      const rec = read(dir);
      if (!rec) continue;
      if (rec.state.status === "pending" || pendingItems(rec.state).length) {
        count++;
        continue;
      }
      rec.log.close();
      recs.delete(rec.id);
      roots.release(rec.id); // not open: the page does not show it, so its files are not served
    }
    return count;
  }

  function get(id) {
    const key = String(id ?? "");
    if (recs.has(key)) return recs.get(key).round;
    if (!ROUND_ID.test(key)) return null;
    for (const dir of roundDirs(key)) {
      const rec = read(dir);
      if (rec) return rec.round;
    }
    return null;
  }

  const byAge = (a, b) => Date.parse(a.meta.createdAt) - Date.parse(b.meta.createdAt) || a.id.localeCompare(b.id);
  const pendingRecs = () => [...recs.values()].filter((r) => r.state.status === "pending").sort(byAge);
  const pending = () => pendingRecs().map((r) => r.round);

  // ---- the page's actions

  const noneFlags = (draft) => new Map(Object.entries(draft?.answers ?? {}).filter(([, a]) => a?.flag === "none").map(([qid, a]) => [qid, a.note]));

  function saveDraft(round, draft) {
    const rec = recOf(round);
    sync(rec);
    openOnly(rec);
    const before = noneFlags(rec.state.draft);
    const beforeView = shapeOf(viewRec(rec));
    const drafted = append(rec, "draft", { draft: draft ?? null });
    viewMoved(rec, beforeView, drafted.seq);
    // "None, suggest others" on a question becomes a request for the agent when one is listening; otherwise
    // it stays a flag in the draft. Asked once per press: the flag has to be taken off and set again.
    if (listeningRec(rec) && rec.state.status === "pending") {
      for (const [qid, note] of noneFlags(rec.state.draft)) {
        if (before.has(qid)) continue;
        const q = itemsOf(rec).find((x) => x.id === qid);
        if (q) append(rec, "request", { qid, title: q.title || qid, note: String(note ?? "").slice(0, ASK_MAX) });
      }
    }
    if (rec.state.live || rec.state.outbox.at(-1)?.kind === "request") offer(rec);
  }

  // ---- answers, notes and flags: one question per event, so two pages never wipe each other's

  function questionOf(rec, qid, view) {
    if (rec.meta.mode !== "questions") throw refuse("not a questions round", 409);
    const id = String(qid ?? "");
    const entry = view.items.find(e => e.id === id);
    if (!entry) throw refuse("unknown question");
    return entry.item;
  }

  // Appends one per-question event and tells the page: {seq}.
  function perQuestion(round, type, fields) {
    const rec = recOf(round);
    sync(rec);
    openOnly(rec);
    const view = viewRec(rec);
    const { id: qid } = questionOf(rec, fields.qid, view);
    const prev = rec.state.patchSeq;
    const before = noneOf(rec.state);
    const beforeView = shapeOf(view);
    const event = append(rec, type, { ...fields, qid });
    viewMoved(rec, beforeView, event.seq);
    tell("round", rec.round, { seq: event.seq, prev, patch: patchOf(event) });
    requestNone(rec, before);
    if (rec.state.live) offer(rec);
    return { seq: event.seq };
  }

  // "None, suggest others" (an answer or a flag event) becomes a request for the agent when one is listening;
  // otherwise it stays a flag. Asked once per press: the flag has to be taken off and set again.
  const noneOf = (state) => {
    const out = new Map(Object.entries(state.answers ?? {}).filter(([, a]) => a?.flag === "none").map(([qid, a]) => [qid, a.note]));
    for (const [qid, f] of Object.entries(state.flags ?? {})) if (f?.flag === "none") out.set(qid, f.note ?? out.get(qid));
    return out;
  };
  function requestNone(rec, before) {
    if (!listeningRec(rec) || rec.state.status !== "pending") return;
    let asked = false;
    for (const [qid, note] of noneOf(rec.state)) {
      if (before.has(qid)) continue;
      const q = itemsOf(rec).find((x) => x.id === qid);
      if (q) (append(rec, "request", { qid, title: q.title || qid, note: String(note ?? "").slice(0, ASK_MAX) }), (asked = true));
    }
    if (asked) offer(rec);
  }

  // answer: the page's answer object for the question, or null to clear it.
  function saveAnswer(round, { qid, answer } = {}) {
    if (answer !== null && (typeof answer !== "object" || Array.isArray(answer))) throw refuse("answer must be an object or null");
    if (answer !== null && JSON.stringify(answer).length > ANSWER_MAX) throw refuse(`an answer may hold ${ANSWER_MAX} bytes`, 413);
    return perQuestion(round, "answer", { qid, answer });
  }

  // Text typed for a question that is not its answer yet (the question for the agent being written).
  function saveNote(round, { qid, text } = {}) {
    if (text !== undefined && text !== null && typeof text !== "string") throw refuse("text must be a string");
    return perQuestion(round, "note", { qid, text: String(text ?? "").slice(0, NOTE_TEXT_MAX) });
  }

  // flag: "none" (none of these, suggest others), "later" (decide later, revisit when …) or null.
  function saveFlag(round, { qid, flag, revisit, note } = {}) {
    if (flag !== null && flag !== undefined && !FLAG_VALUES.includes(flag)) throw refuse(`flag must be ${FLAG_VALUES.join(", ")} or null`);
    const text = (v) => (typeof v === "string" ? v.trim() : "");
    return perQuestion(round, "flag", {
      qid,
      flag: flag ?? null,
      ...(flag && text(revisit) ? { revisit: text(revisit).slice(0, REVISIT_MAX) } : {}),
      ...(flag && text(note) ? { note: text(note).slice(0, NOTE_TEXT_MAX) } : {}),
    });
  }

  // 3.0: what the rules changed, without the answers themselves (the page has those). An answer that makes
  // a rule ghost, restore or mark stale moves the view; the page hears it as a round patch. The answer
  // event (M2 core) calls viewMoved the same way.
  const shapeOf = (view) => (view ? JSON.stringify({ items: view.items, ghosts: view.ghosts, stale: view.stale, staleReasons: view.staleReasons }) : "");
  function viewMoved(rec, before, seq) {
    const view = viewRec(rec);
    if (view && shapeOf(view) !== before) tell("view", rec.round, viewOut(rec), seq);
  }

  // An upload that was not logged leaves nothing behind: not the file, not an empty files/.
  function discard(file, dir) {
    rmSync(file, { force: true });
    try {
      rmdirSync(dir);
    } catch {}
  }

  function saveUpload(round, name, type, buf) {
    const rec = recOf(round);
    sync(rec);
    openOnly(rec);
    const dir = join(rec.dir, "files");
    const safe = basename(String(name || "file")).replace(/[^\p{L}\p{N}._ -]/gu, "_").slice(-80) || "file";
    let file = join(dir, `${now().toString(36)}-${safe}`);
    try {
      mkdirSync(dir, { recursive: true, mode: 0o700 });
      try {
        writeFileSync(file, buf, { flag: "wx", mode: PRIVATE });
      } catch (err) {
        if (err.code !== "EEXIST") throw err;
        file = join(dir, `${now().toString(36)}-${hex(2)}-${safe}`);
        writeFileSync(file, buf, { flag: "wx", mode: PRIVATE });
      }
    } catch (err) {
      if (err.code !== "EEXIST") discard(file, dir);
      throw diskError(err);
    }
    try {
      append(rec, "upload", { path: file, name: safe, size: buf.length, mime: String(type ?? "") });
    } catch (err) {
      discard(file, dir);
      throw err;
    }
    return { path: file, url: roots.within(rec.id, () => roots.publishFile(file)), name: safe, size: buf.length, type };
  }

  const entryOut = (rec, id) => dialogOut(rec).find((d) => d.id === id);

  // In a review the question is about a piece of the diff (or a chapter), and may name one of its lines.
  function ask(round, { qid, text, line, side } = {}) {
    const rec = recOf(round);
    sync(rec);
    openOnly(rec);
    const item = itemsOf(rec).find((q) => q.id === qid);
    if (!item) throw refuse("unknown question");
    const anchor = rec.review ? anchorOf(rec, qid, { line, side }) : {};
    const id = hex(3);
    append(rec, "ask", { id, qid, title: item.title || qid, text: String(text ?? "").trim().slice(0, ASK_MAX), ...anchor });
    offer(rec);
    tell("dialog", rec.round);
    tell("change");
    return entryOut(rec, id);
  }

  // A held non-events waiter cannot hear a message. Keep it queued even when the CLI is waiting.
  const hearingRec = (rec) => rec.held ? rec.held.events === true : listeningRec(rec);
  const hearing = (round) => hearingRec(recOf(round));
  const publicThread = (round) => threadOut(recOf(round));

  function message(round, { text, id: requestId } = {}) {
    const rec = recOf(round);
    sync(rec);
    openOnly(rec);
    const value = typeof text === "string" ? text.trim() : "";
    if (!value || value.length > ASK_MAX) throw refuse(`message must contain 1–${ASK_MAX} characters`);
    // A browser retries a lost HTTP response with the same id; it must not enqueue the message twice.
    if (requestId !== undefined && (typeof requestId !== "string" || !/^[a-zA-Z0-9_-]{8,80}$/.test(requestId))) throw refuse("invalid message id");
    const old = requestId && rec.state.thread.find(m => m.id === requestId);
    if (old) {
      if (old.from !== "user" || old.text !== value || old.replyTo) throw refuse("message id already used");
      return publicThread(round).find(m => m.id === old.id);
    }
    const id = requestId || hex(12);
    append(rec, "message", { id, text: value });
    offer(rec);
    tell("thread", round);
    tell("change");
    return publicThread(round).find(m => m.id === id);
  }

  function pickMessage(round, { id, picked } = {}) {
    const rec = recOf(round);
    sync(rec);
    openOnly(rec);
    const reply = rec.state.thread.find(m => m.id === id && m.from === "agent");
    if (!reply?.choice?.options.includes(picked)) throw refuse("unknown choice option");
    if (reply.picked !== undefined) {
      if (reply.picked !== picked) throw refuse("choice already picked");
      return publicThread(round).find(m => m.replyTo === id);
    }
    const msgId = hex(12);
    append(rec, "message", { id: msgId, replyTo: id, picked, text: `The user picked «${picked}» for «${reply.choice.text}».` });
    offer(rec);
    tell("thread", round);
    tell("change");
    return publicThread(round).find(m => m.id === msgId);
  }

  // The agent's explanation answers the ask it names, else the open ask of that question, else starts an entry.
  function explain(round, { qid, askId, text, media, choice, recheck, patch: update } = {}) {
    const rec = recOf(round);
    sync(rec);
    openOnly(rec);
    const q = String(qid ?? "");
    const buttons = checkedThreadReply(rec.state, { qid: q, askId, choice });
    const found = q && dialogEntry(rec.state, { qid: q, askId });
    if (q && !found && !itemsOf(rec).some((x) => x.id === q)) throw refuse("unknown question");
    if (found?.recheck || recheck != null) {
      if (!found?.recheck || found.id !== askId || found.qid !== q || found.reply || !rec.state.visual)
        throw refuse("Use the pending recheck question and askId from wait.", 409);
      if (typeof text !== "string" || !text.trim() || text.length > 2000) throw refuse("Describe the observed recheck result briefly.");
      recheck = checkedReport(recheck, found.recheck.build);
    }
    if (media) media = { ...media };
    const patched = update ? patch(round, update, media) : null;
    if (!patched) issueOps(rec.state.issues, [], media);
    if (!q) {
      const id = hex(12);
      append(rec, "thread-reply", { id, ...(askId ? { askId } : {}), text: String(text ?? ""), ...(media ? { media } : {}), ...(buttons ? { choice: buttons } : {}) });
      const entry = publicThread(round).find(m => m.id === id);
      tell("thread", round, entry);
      return patched ? { ...entry, patched } : entry;
    }
    const id = found ? found.id : hex(3);
    append(rec, "reply", { id, qid: q, ...(recheck && { recheck }), ...(askId ? { askId: String(askId) } : {}), text: String(text ?? ""), ...(media && typeof media === "object" ? { media } : {}) });
    if (recheck) tell("round", round, { seq: round.seq, patch: { visual: structuredClone(rec.state.visual) } });
    const entry = entryOut(rec, id);
    tell("dialog", rec.round, entry);
    return patched ? { ...entry, patched } : entry;
  }

  // ---- a review round: comments on lines, chapters marked read, the diff a group at a time

  function snapshotState(spec, snapshot) {
    const { meta, contents } = snapshot;
    const built = buildReview(spec, snapshot.patch);
    const items = built.pieces.map(p => ({ id: p.id, title: p.file + (p.section ? " @@ " + p.section : "") }));
    return { meta, built, contents, items: [...items, ...spec.chapters.map(c => ({ id: c.id, title: c.title }))] };
  }

  // Selection is additive. Files are appended so existing piece IDs, comments
  // and review anchors keep their meaning. A second tab must refresh before
  // accepting the enlarged snapshot. No bytes from outside the list are read.
  async function includeFiles(round, body) {
    const rec = reviewRec(round);
    openOnly(rec);
    const { meta, contents } = rec.review;
    const scope = meta.workingTree;
    if (!scope || body?.version !== meta.head) throw refuse("The review version changed. Reload this round.", 409);
    if (!Array.isArray(body.files) || !body.files.length || body.files.some(file => !scope.other.includes(file)))
      throw refuse("Choose files offered in this review.");
    const selected = [...scope.files, ...body.files];
    const snapshot = await workingSnapshot({
      top: round.top, now, workingTree: { files: selected, mixed: scope.mixed },
    });
    if (meta.base !== snapshot.meta.base || contents.some((item, i) => item.path !== snapshot.contents[i]?.path || item.new !== snapshot.contents[i]?.new)
        || await workingNewer(round.top, meta)) throw refuse("Selected files changed. Ask for a new snapshot.", 409);
    // Never broaden a link to include a file created after this review opened.
    snapshot.meta.workingTree.other = snapshot.meta.workingTree.other.filter(p => scope.other.includes(p));
    snapshot.meta.workingTree.expandedFrom = scope.expandedFrom || meta.head;
    const state = snapshotState(rec.spec, snapshot);
    const settings = readEffective(round.dataDir, home).reviewers.value;
    const requirement = reviewerRequirement({ stats: snapshot.meta.stats, paths: state.built.paths, settings, spec: rec.spec });
    const error = [...state.built.issues, ...reviewerIssues(rec.spec, requirement)].find(i => i.level === "error");
    if (error) throw refuse(error.message, 422);
    snapshot.meta.reviewers = requirement;
    openOnly(rec);
    if (rec.review.meta !== meta) throw refuse("The review version changed. Reload this round.", 409);
    writeAtomic(join(rec.dir, "review", "selected.json"), JSON.stringify(snapshot), PRIVATE);
    rec.review = state;
    tell("change");
    return { version: snapshot.meta.head };
  }

  function reviewRec(round) {
    const rec = recOf(round);
    if (!rec.review) throw refuse("not a review round", 409);
    return rec;
  }

  // Where a comment or a question points: the piece's file, and the line with its code when one is named.
  // A line the piece does not have is refused: a comment never hangs on a line nobody can see.
  function anchorOf(rec, hunk, { line, side } = {}) {
    const piece = rec.review.built.pieces.find((p) => p.id === hunk);
    if (!piece) return {};
    if (line === undefined || line === null) return { file: piece.file };
    const at = side === "old" ? "old" : "new";
    const found = Number.isInteger(line) ? lineOf(rec.review.built, piece.id, at, line) : null;
    if (!found) throw refuse(`piece ${piece.id} has no line ${line} on its ${at} side`);
    return { file: piece.file, line, side: at, code: found.text.slice(0, 400) };
  }

  const reviewChange = (rec, seq) => tell("round", rec.round, { seq, patch: { review: reviewOf(rec.state) } });

  // A comment of kind fix or nit on a piece, on one of its lines when `line` is given: {id, seq}.
  // With `id` it rewrites that comment; a question is not a comment, it goes to the agent at once (ask).
  function saveComment(round, { id, hunk, line, side, kind, text } = {}) {
    const rec = reviewRec(round);
    sync(rec);
    openOnly(rec);
    const said = String(text ?? "").trim().slice(0, ASK_MAX);
    if (!said) throw refuse("a comment needs text");
    if (!COMMENT_KINDS.includes(kind)) throw refuse(`kind is one of: ${COMMENT_KINDS.join(", ")} (a question goes through ask)`);
    const before = id ? rec.state.review.comments[String(id)] : null;
    if (id && !before) throw refuse("unknown comment", 404);
    const piece = before ? before.hunk : String(hunk ?? "");
    if (!rec.review.built.pieces.some((p) => p.id === piece)) throw refuse("unknown piece of the diff");
    const anchor = before ? { file: before.file, ...(Number.isInteger(before.line) ? { line: before.line, side: before.side, code: before.code } : {}) } : anchorOf(rec, piece, { line, side });
    const event = append(rec, "comment", { id: before ? before.id : hex(4), hunk: piece, kind, text: said, ...anchor });
    reviewChange(rec, event.seq);
    return { id: event.id, seq: event.seq };
  }

  function removeComment(round, id) {
    const rec = reviewRec(round);
    sync(rec);
    openOnly(rec);
    if (!rec.state.review.comments[String(id ?? "")]) throw refuse("unknown comment", 404);
    const event = append(rec, "comment", { id: String(id), text: "" });
    reviewChange(rec, event.seq);
    return { seq: event.seq };
  }

  // A chapter is read as a whole, or not read after all: {seq}.
  function markRead(round, { chapter, read } = {}) {
    const rec = reviewRec(round);
    sync(rec);
    openOnly(rec);
    const id = String(chapter ?? "");
    if (!rec.spec.chapters.some((c) => c.id === id)) throw refuse("unknown chapter");
    const event = append(rec, "read", { chapter: id, read: read !== false });
    reviewChange(rec, event.seq);
    tell("change");
    return { seq: event.seq };
  }

  function answerDecision(round, { chapter, at, answer, lang } = {}) {
    const rec = reviewRec(round);
    sync(rec);
    openOnly(rec);
    const place = rec.spec.chapters.find((c) => c.id === chapter)?.focus.filter((f) => f.at === at && f.kind === "decision" && f.question);
    if (place?.length !== 1 || !["yes", "no", null].includes(answer)) throw refuse("unknown decision or answer");
    const event = append(rec, "decision", { chapter, place: at, answer, lang: ["en", "ru"].includes(lang) ? lang : rec.spec.lang });
    reviewChange(rec, event.seq);
    return { seq: event.seq };
  }

  function decideFinding(round, { id, decision, reason } = {}) {
    const rec = reviewRec(round);
    sync(rec);
    openOnly(rec);
    if (!rec.spec.reviewers?.findings?.some(f => f.id === id)) throw refuse("unknown finding", 404);
    if (!["fix", "dismissed", null].includes(decision)) throw refuse("decision must be fix, dismissed or null");
    if (reason !== undefined && typeof reason !== "string") throw refuse("reason must be a string");
    const detail = decision === "dismissed" ? reason?.trim().slice(0, 500) : "";
    const event = append(rec, "finding", { id, decision, ...(detail ? { reason: detail } : {}) });
    reviewChange(rec, event.seq);
    return { seq: event.seq };
  }

  function markResolution(round, { ref, owner } = {}) {
    const rec = reviewRec(round);
    sync(rec);
    openOnly(rec);
    if (!rec.review.meta.resolved?.some(row => row.ref === ref)) throw refuse("unknown previous item", 404);
    if (!["accepted", "notFixed", null].includes(owner)) throw refuse("owner must be accepted, notFixed or null");
    const event = append(rec, "resolution", { ref, owner });
    reviewChange(rec, event.seq);
    return { seq: event.seq };
  }

  function markCoverage(round, { pieces } = {}) {
    const rec = reviewRec(round);
    sync(rec);
    openOnly(rec);
    if (!pieces || typeof pieces !== "object" || Array.isArray(pieces)) throw refuse("pieces must map piece ids to part or opened");
    const known = new Set(rec.review.built.pieces.map((p) => p.id));
    for (const [id, value] of Object.entries(pieces)) if (!known.has(id) || !["part", "opened"].includes(value)) throw refuse("unknown piece or coverage state");
    const changed = Object.fromEntries(Object.entries(pieces).filter(([id, value]) => rec.state.review.coverage?.[id] !== "opened" && rec.state.review.coverage?.[id] !== value));
    if (!Object.keys(changed).length) return { seq: rec.state.lastSeq };
    const event = append(rec, "coverage", { pieces: changed });
    reviewChange(rec, event.seq);
    return { seq: event.seq };
  }

  // What the page opens a review with: the snapshot's facts and counts, the comments and read marks so far.
  function reviewView(round) {
    const rec = recOf(round);
    if (!rec.review) return null;
    const { meta, built } = rec.review;
    const state = reviewOf(rec.state);
    const resolved = meta.previous ? markedResolutions(meta.resolved, state.resolutionOwners) : undefined;
    return { ...reviewIndex(rec.spec, meta, built), ...state, ...(resolved ? { resolved } : {}) };
  }

  // The pieces of one group with their lines: "ch:<id>", "mech:<index>" or "rest".
  function reviewGroup(round, group) {
    const rec = reviewRec(round);
    const pieces = groupPieces(rec.spec, rec.review.built, group);
    if (!pieces) throw refuse("unknown group", 404);
    return { group: String(group), pieces };
  }

  // One file of the snapshot, whole, at its old or new commit: read from git, which keeps both. Only a
  // file the snapshot names is served (git.mjs refuses any other path).
  async function reviewFile(round, { path, side } = {}) {
    const rec = reviewRec(round);
    const { meta, built } = rec.review;
    const old = side === "old";
    const file = built.files.find((f) => f.path === path || f.oldPath === path);
    let text;
    if (meta.workingTree) {
      const row = rec.review.contents.find(item => item.path === path);
      if (!file || !row) throw refuse("Choose a file of this review's snapshot.");
      const encoded = old ? row.old : row.new;
      text = encoded === null || file.binary ? null : Buffer.from(encoded, "base64").toString("utf8");
    } else {
      text = await fileAt(rec.meta.top || rec.meta.project, old ? meta.base : meta.head, old ? (file?.oldPath ?? path) : (file?.path ?? path), built.paths);
    }
    // Every hunk of the file with the piece it is: the page lays them all into the text, so the whole
    // file is read with its whole diff, whichever chapter each hunk went to.
    const fileIndex = built.files.indexOf(file);
    const hunks = built.pieces.filter((p) => p.kind === "hunk" && p.fileIndex === fileIndex).map((p) => ({ id: p.id, oldStart: p.oldStart, oldLines: p.oldLines, newStart: p.newStart, newLines: p.newLines, lines: file.hunks[p.hunkIndex].lines }));
    return { path: String(path), side: old ? "old" : "new", commit: old ? meta.base : meta.head, binary: Boolean(file?.binary), text, hunks };
  }

  // "Newer exists": the commit the reviewed branch (or ref) names now, when it is not the snapshot's head
  // any more: { head }. null when nothing moved, or when git cannot say.
  async function reviewNewer(round, options) {
    const rec = recOf(round);
    if (!rec.review) return null;
    const { meta } = rec.review;
    if (meta.workingTree) return workingNewer(round.top, meta, options);
    try {
      const head = await resolveCommit(rec.meta.top || rec.meta.project, meta.branch ? `refs/heads/${meta.branch}` : meta.headRef);
      return head && head !== meta.head ? { head } : null;
    } catch {
      return null;
    }
  }

  async function reviewDelivery(round, item) {
    if (!item?.payload?.range || item.payload.mode !== "review") return item;
    const rec = recOf(round);
    const newer = await reviewNewer(round);
    if (!newer) return item;
    const payload = { ...item.payload, range: { ...item.payload.range, newer } };
    payload.digest = reviewDigest(rec.spec, payload);
    // The stable address must contain the same commit warning as the wait reply.
    const result = { ...rec.state.result, range: payload.range, digest: payload.digest };
    const out = { result, text: pretty(result), brief: null };
    const problems = [writeOwn(rec, out)];
    if (copied(rec) && copyOwner(rec) === "mine") problems.push(writeCopy(rec, out));
    const warning = problems.filter(Boolean).join("; ");
    if (warning) payload.warning = warning;
    return { ...item, payload };
  }

  function changeVisual(round, body) {
    const rec = recOf(round);
    sync(rec);
    openOnly(rec);
    if (!rec.state.visual) throw refuse("Not a visual acceptance round", 409);
    const event = body.op === "recheck"
      ? append(rec, "ask", { id: hex(6), ...requestFor(rec, body) })
      : append(rec, "visual", { change: visualChange(rec, body) });
    const { seq } = event;
    if (body.op === "recheck") {
      offer(rec);
      tell("dialog", rec.round);
    }
    const visual = structuredClone(rec.state.visual);
    tell("round", round, {seq, patch:{visual}});
    tell("change");
    return {visual,seq};
  }

  function visualResult(rec, payload) {
    return {version:2, format:ANSWERS_FORMAT, mode:"visual", round:rec.id, title:rec.spec.title,
      submittedAt:new Date(now()).toISOString(), range:rec.spec.range, previous:rec.spec.previous,
      ...rec.state.visual, ...visualVerdict(rec.spec,rec.state.visual,payload), thread:threadResult(rec.state), dialog:talkOf(rec.state),
      replies: (rec.spec.replies ?? []).map(({original, ...reply}) => {
        const {image, video, ...anchor} = original;
        return {...reply, original:anchor};
      })};
  }

  function reviewResult(rec, payload, extra, newer) {
    const base = { version: 2, format: ANSWERS_FORMAT, mode: "review", round: rec.id, source: rec.meta.source, title: rec.state.title, submittedAt: new Date(now()).toISOString(), thread: threadResult(rec.state) };
    return buildReviewResult({ base, spec: rec.spec, meta: { ...rec.review.meta, ...(newer ? { newer } : {}) }, placed: rec.review.built.placed, pieces: rec.review.built.pieces, review: reviewOf(rec.state), dialog: rec.state.dialog, payload, extra, lineKind: (hunk, side, line) => lineOf(rec.review.built, hunk, side, line)?.t });
  }

  function checkSwipeSeq(rec, swipeSeq) {
    if (swipeSeq === undefined) return;
    if (!Number.isSafeInteger(swipeSeq) || swipeSeq < 0) throw refuse("invalid swipe sequence");
    if (swipeSeq !== rec.state.lastSeq) {
      throw Object.assign(refuse("The swipe interview changed. Review it again.", 409), { swipeChanged: true });
    }
  }

  function swipeAnswer(round, answer = {}, { swipeSeq } = {}) {
    const rec = recOf(round);
    sync(rec);
    checkSwipeSeq(rec, swipeSeq);
    openOnly(rec);
    append(rec, "swipe", swipePayload(rec.state, answer));
    tell("deck", rec.round);
    offer(rec);
    tell("change");
    return structuredClone(rec.state.swipe.answers);
  }

  // patch: normalized and unpublished (swipe.mjs normalizePatch); its media is published on the way to the page.
  function push(round, patch = {}) {
    const rec = recOf(round);
    sync(rec);
    openOnly(rec);
    if (!rec.state.swipe) throw refuse("not a swipe round");
    const { deck, answers } = rec.state.swipe;
    // 3.0 (R6): the push goes through the patch engine, logged as a patch event.
    const { patch: p, issues, added } = pushAsPatch(rec.state, patch);
    if (p.ops.length) {
      const errors = validatePatch(viewRec(rec), p).filter((i) => i.level === "error");
      if (errors.length) throw Object.assign(refuse(`push refused: ${errors.map((e) => `${e.path}: ${e.message}`).join("; ")}`), { issues: errors });
    }
    p.ops = issueOps(rec.state.issues, p.ops);
    const waited = deckStats(deck, answers).left === 0;
    markStack(rec);
    append(rec, "patch", p);
    // The user ran out of cards and waited: new ones are worth a nudge.
    tell("deck", rec.round, { refilled: waited && added > 0 });
    tell("change");
    const sw = rec.state.swipe;
    return { issues, added, stats: deckStats(sw.deck, sw.answers) };
  }

  // "Dig deeper": logged when pressed, so the deck reopens at once and the press survives a restart.
  function deeper(round, { note } = {}) {
    const rec = recOf(round);
    sync(rec);
    openOnly(rec);
    if (!rec.state.swipe) throw refuse("not a swipe round");
    append(rec, "deeper", deeperPayload(rec.state, note));
    rec.idle = false;
    offer(rec);
    tell("deck", rec.round);
    tell("change");
    return { deeper: rec.state.swipe.deeper.length };
  }

  // ---- the end of a round

  const talkOf = (state) => state.dialog.filter((d) => d.reply).map((d) => ({ question: d.qid, ask: d.ask, answer: d.reply.text }));

  // Every question's answer as the page keeps it: the saved one over a blank one.
  // A field of the wrong type (a page of another version wrote it) is read as blank.
  function pageAnswer(q, saved) {
    const blank = emptyAnswer(q);
    const a = { ...blank, ...(saved && typeof saved === "object" && !Array.isArray(saved) ? saved : {}) };
    for (const [k, v] of Object.entries(blank)) if (v !== null && (typeof a[k] !== typeof v || Array.isArray(a[k]) !== Array.isArray(v))) a[k] = v;
    return a;
  }
  const pageAnswers = (rec, questions) => Object.fromEntries(questions.map((q) => [q.id, pageAnswer(q, rec.state.answers[q.id])]));

  const shownByUserOrAgent = (view) => new Map(view.restored.map((id) => [id, "shown"]));

  // The flags kept beside the answers go into each question's entry: flag, revisit, and the flag's note with
  // the question's own. A flag replaces an answer the page filled in itself (auto). A "Yes, but…" condition
  // the answer holds is kept as `condition`. Hidden questions (showIf) get nothing.
  function withFlags(rec, answers, questions, restored) {
    const out = { ...answers };
    const { flags, answers: given } = rec.state;
    const conditionOf = (qid) => (typeof given[qid]?.condition === "string" ? given[qid].condition.trim() : "");
    // Nothing kept beside the answers: the page's answers go as they are.
    if (!questions.some((q) => flags[q.id] || conditionOf(q.id))) return out;
    const full = pageAnswers(rec, questions);
    for (const q of questions) {
      if (!isVisible(q, full, restored)) continue;
      let r = out[q.id];
      const f = flags[q.id];
      if (f) {
        const base = r && !r.auto ? r : {};
        const note = [base.note, f.note].filter(Boolean).join("\n");
        r = { ...base, flag: f.flag, ...(f.revisit ? { revisit: f.revisit } : {}), ...(note ? { note } : {}) };
      }
      const condition = conditionOf(q.id);
      if (r && !r.auto && condition && !r.condition) r = { ...r, condition };
      if (r) out[q.id] = r;
    }
    return out;
  }

  function questionsResult(rec, payload, extra) {
    const state = rec.state;
    const base = { version: 2, format: ANSWERS_FORMAT, ...(rec.spec.browse && { browse: true }), round: rec.id, source: rec.meta.source, title: state.title, submittedAt: new Date(now()).toISOString(), thread: threadResult(rec.state) };
    if (payload.cancelled) return { ...base, cancelled: true, ...(base.thread.length ? { digest: threadDigest(base.thread) } : {}) };
    const view = viewRec(rec);
    const current = questionSpec(rec, view);
    const talk = talkOf(state);
    const answers = payload.answers && typeof payload.answers === "object" ? payload.answers : {};
    const result = {
      ...base,
      ...extra,
      elapsedSec: Number.isFinite(payload.elapsedSec) ? payload.elapsedSec : undefined,
      answers: rec.spec.browse ? {} : withFlags(rec, answersInBudget(rec, answers), current.questions, shownByUserOrAgent(view)),
      ...(payload.comment ? { comment: String(payload.comment) } : {}),
      // Answers imported from an exported file: who answered, and from which file.
      ...(typeof payload.name === "string" && payload.name.trim() ? { name: payload.name.trim().slice(0, 80) } : {}),
      ...(typeof payload.importedFrom === "string" && payload.importedFrom ? { importedFrom: payload.importedFrom } : {}),
      ...(payload.attachments?.length ? { attachments: payload.attachments.map(String) } : {}),
      ...(talk.length ? { dialog: talk } : {}),
      ...(rec.spec.leftOut?.length ? { leftOut: rec.spec.leftOut } : {}),
    };
    // R9: a ghost's answer is left out of answers; the file names the ghosts and why.
    if (view?.ghosts.length) {
      const gone = new Set(view.ghosts.map((g) => g.id));
      result.answers = Object.fromEntries(Object.entries(result.answers).filter(([id]) => !gone.has(id)));
      result.ghosts = view.ghosts;
    }
    if (current.issues) {
      for (const q of current.questions) {
        const answer = result.answers[q.id];
        if (!answer || typeof answer !== "object") continue;
        const { issueRefs: _supplied, ...rest } = answer;
        const { issueRefs } = answerIssues(q, rest);
        result.answers[q.id] = issueRefs.length ? { ...rest, issueRefs } : rest;
      }
    }
    if (!extra.dismissed) checkSubmissions(current, result, shownByUserOrAgent(view));
    result.digest = [rec.spec.browse && `Closed collection: ${state.title}`, digest(current, result), threadDigest(result.thread)].filter(Boolean).join("\n\n");
    return result;
  }

  // The swipe result: every answer, the agent's brief, and (once sent) the brief as markdown next to the answers.
  function swipeResult(rec, payload, extra, briefFile) {
    const state = rec.state;
    const { deck, answers, deeper: presses } = state.swipe;
    const base = { version: 2, format: ANSWERS_FORMAT, mode: "swipe", round: rec.id, source: rec.meta.source, title: state.title, submittedAt: new Date(now()).toISOString(), thread: threadResult(rec.state) };
    if (payload.cancelled) return { ...base, cancelled: true, ...(base.thread.length ? { digest: threadDigest(base.thread) } : {}) };
    const note = typeof payload.note === "string" ? payload.note.trim().slice(0, NOTE_MAX) : "";
    const talk = talkOf(state);
    const unread = pendingEntries(state);
    return {
      ...base,
      ...extra,
      goal: deck.goal,
      stoppedBy: deck.done ? "agent" : "user",
      stats: deckStats(deck, answers),
      confidence: deck.confidence,
      answers: Object.fromEntries(
        liveCards(deck)
          .filter((c) => answers[c.id])
          .map((c) => [c.id, { ...(answers[c.id].issueRefs && { issueRefs: answers[c.id].issueRefs }), side: answers[c.id].side, label: sideLabel(c, answers[c.id].side, answers[c.id].text), ...(answers[c.id].hesitated ? { hesitated: true } : {}) }]),
      ),
      brief: deck.brief,
      // R9 for a deck: cards the deck skips, with why; their answers stay in the log, not here.
      ...(deck.ghosts && Object.keys(deck.ghosts).length ? { ghosts: Object.entries(deck.ghosts).map(([id, reason]) => ({ id, reason })) } : {}),
      ...(briefFile ? { briefFile } : {}),
      ...(note ? { note } : {}),
      ...(presses.length ? { deeper: { rounds: presses.length, notes: presses.map((d) => d.note).filter(Boolean) } } : {}),
      ...(unread.length ? { unread: batchDigest(deck, unread) } : {}),
      ...(talk.length ? { dialog: talk } : {}),
      digest: [finalDigest(deck, answers), threadDigest(base.thread)].filter(Boolean).join("\n\n"),
    };
  }

  // Where a sent round's brief goes: next to the answers file of a spec file, else in the round dir.
  const briefPath = (rec) => (rec.meta.specFile && rec.meta.outPath ? `${rec.meta.outPath.replace(/(\.answers)?\.json$/i, "")}.brief.md` : join(rec.dir, "brief.md"));

  const ownAnswers = (rec) => join(rec.dir, "answers.json");
  const ownBrief = (rec) => join(rec.dir, "brief.md");
  // The round came from a spec file: its answers are also copied next to it (`<slug>.answers.json`).
  const copied = (rec) => Boolean(rec.meta.specFile && rec.meta.outPath);
  const notMine = (rec) => `the answers next to the spec file (${rec.meta.outPath}) are not this round's; this round's are saved in ${ownAnswers(rec)}`;

  // Whose answers the file next to the spec holds. Every round of one spec file shares it, so it is this
  // round's copy only when it parses and names this round. "older"/"newer" are told apart only for
  // rounds of this project on disk (by number); anything else (a 2.x round, not a round) is "unknown".
  function copyOwner(rec) {
    let text;
    try {
      text = readFileSync(rec.meta.outPath, "utf8");
    } catch (err) {
      return err.code === "ENOENT" ? "missing" : "unknown";
    }
    let other;
    try {
      other = JSON.parse(text)?.round;
    } catch {
      return "torn";
    }
    if (other === rec.id) return "mine";
    if (typeof other !== "string" || !ROUND_ID.test(other) || !existsSync(join(dirname(rec.dir), other, "meta.json"))) return "unknown";
    return numberOf(other) < numberOf(rec.id) ? "older" : "newer";
  }

  function resultFiles(rec) {
    const { result } = rec.state;
    const brief = rec.meta.mode === "swipe" && !result.cancelled ? briefMarkdown(rec.state.swipe.deck, rec.state.swipe.answers, { note: result.note || "" }) : null;
    return { result, text: pretty(result), brief };
  }

  // brief.md, then answers.json, in the round dir: answers.json there means the brief is there too.
  // A problem string or null.
  function writeOwn(rec, { text, brief }) {
    try {
      if (brief !== null) writeAtomic(ownBrief(rec), brief, PRIVATE);
      writeAtomic(ownAnswers(rec), text, PRIVATE);
      return null;
    } catch (err) {
      return `could not write ${ownAnswers(rec)}: ${err.message}`;
    }
  }

  // The brief beside the spec file, then the copy of the answers: a copy that names this round means its
  // brief is there too, so delivery can tell from the copy alone, after a restart as well. A problem
  // string or null.
  function writeCopy(rec, { result, text, brief }) {
    const { outPath } = rec.meta;
    if (brief !== null && result.briefFile && result.briefFile !== ownBrief(rec)) {
      try {
        writeAtomic(result.briefFile, brief);
      } catch (err) {
        return `could not write the brief next to the spec file (${result.briefFile}): ${err.message}; this round's answers and brief are saved in ${rec.dir}`;
      }
    }
    try {
      writeAtomic(outPath, text);
      return null;
    } catch (err) {
      return `could not write the answers next to the spec file (${outPath}): ${err.message}; they are saved in ${ownAnswers(rec)}`;
    }
  }

  // The end of a round, run once by whatever ended it (finish, dismiss, or sync bringing back their
  // line): the result files for a sent or cancelled round, the held waiter's item, the callbacks.
  // Returns the files' warning, if any.
  function ended(rec) {
    const sent = FINAL.has(rec.state.status);
    const warning = sent ? writeResult(rec).warning : undefined;
    offer(rec);
    if (sent) tell("finish", rec.round, structuredClone(rec.state.result));
    tell("change");
    return warning;
  }

  // After the result is in the log: answers.json (and brief.md) in the round dir, then the copy next to
  // the spec file, unless a newer round of that spec already put its answers there. A copy that cannot
  // be written is a warning, never a lost round.
  function writeResult(rec) {
    const out = resultFiles(rec);
    const problems = [writeOwn(rec, out)];
    if (copied(rec)) problems.push(copyOwner(rec) === "newer" ? notMine(rec) : writeCopy(rec, out));
    const warning = problems.filter(Boolean).join("; ");
    rec.saved = warning ? { warning } : {};
    return rec.saved;
  }

  // payload: the page's submit body ({answers, comment, attachments, elapsedSec}, {note} for a swipe
  // round, {cancelled: true}); an import adds {name, importedFrom} and is logged as `imported`.
  function finish(round, payload = {}, { newer } = {}) {
    const rec = recOf(round);
    sync(rec);
    const swipe = rec.meta.mode === "swipe";
    if (swipe && !payload.cancelled) checkSwipeSeq(rec, payload.swipeSeq);
    if (rec.state.status !== "pending") return structuredClone(rec.state.result);
    const review = rec.meta.mode === "review";
    // R5: an answer marked for checking is confirmed (answered again or kept) before the round is sent.
    if (!payload.cancelled && !payload.importedFrom) {
      const view = viewRec(rec);
      if (view?.stale.length) throw Object.assign(refuse(`answers to check first: ${view.stale.join(", ")}`, 409), { stale: view.stale.map((id) => ({ id, reason: view.staleReasons[id] ?? "" })) });
    }
    if (review && rec.review.meta.workingTree && !payload.cancelled) {
      if (payload.version !== rec.review.meta.head) throw refuse("The review version changed. Reload this round.", 409);
      if (payload.verdict !== "return" && newer !== null) throw refuse("Files changed since the snapshot. Request a fresh review.", 409);
    }
    if (review && !payload.cancelled && !["approve", "nits", "return"].includes(payload.verdict)) throw refuse("a review ends with a verdict: approve, nits or return");
    const result = rec.meta.mode === "visual" ? visualResult(rec, payload) : swipe ? swipeResult(rec, payload, {}, briefPath(rec)) : review ? reviewResult(rec, payload, {}, newer) : questionsResult(rec, payload, {});
    if (!result.cancelled && hasHistory(rec.spec)) {
      const current = rec.meta.mode === "questions" ? questionSpec(rec) : rec.spec;
      const project = round.top ? openProject(round.top, home) : { dataDir: round.dataDir };
      if (project.dataDir !== round.dataDir) throw refuse("The project has changed. Check the original task.", 409);
      const returning = (review || round.mode === "visual") && result.verdict === "return";
      const outdated = checkTask(project, current, round.mode, { returning });
      if (outdated.length) {
        result.outdatedDecisions = outdated;
        result.digest = review ? reviewDigest(current, result) : result.digest + "\n" + outdatedNotice(outdated);
      }
    }
    const type = result.cancelled ? "cancelled" : !swipe && result.importedFrom ? "imported" : "sent";
    append(rec, type, { result });
    const warning = ended(rec);
    return { ...structuredClone(rec.state.result), ...(warning ? { warning } : {}) };
  }

  // The user closes the round from the inbox: what was answered so far is kept in the log and nothing
  // is written next to the spec. A waiter gets a `dismissed` item (see take) so no agent hangs on it.
  function dismiss(round) {
    const rec = recOf(round);
    sync(rec);
    if (rec.state.status !== "pending") return structuredClone(rec.state.result);
    const draft = rec.state.draft && typeof rec.state.draft === "object" ? rec.state.draft : {};
    // What was answered so far, as the agent reads answers: questions with nothing in them are left out.
    const something = (v) => !(Array.isArray(v) && !v.length);
    // A spec the page cannot read (not prepared) gives the answers as they were saved.
    const finalized = () => {
      try {
        const view = viewRec(rec);
        const spec = questionSpec(rec, view);
        return finalizeAnswers(spec, pageAnswers(rec, spec.questions), { forced: shownByUserOrAgent(view) });
      } catch {
        return { ...rec.state.answers };
      }
    };
    const answered = () => Object.fromEntries(Object.entries(finalized()).filter(([, r]) => r && typeof r === "object" && Object.values(r).some(something)));
    const result =
      rec.meta.mode === "visual" ? visualResult(rec, {dismissed:true}) : rec.meta.mode === "swipe"
        ? swipeResult(rec, {}, { dismissed: true }, null)
        : rec.meta.mode === "review"
        ? reviewResult(rec, {}, { dismissed: true })
        : questionsResult(rec, { answers: answered(), comment: draft.comment, attachments: Array.isArray(draft.commentFiles) ? draft.commentFiles : undefined, elapsedSec: draft.elapsedSec }, { dismissed: true });
    append(rec, "dismissed", { result });
    ended(rec);
    return structuredClone(rec.state.result);
  }

  // ---- delivery to the agent (Task 8 builds acknowledgement on next and ack)

  // Does this answers file hold this round's answers? (It parses and names the round.)
  function holds(file, rec) {
    try {
      return JSON.parse(readFileSync(file, "utf8"))?.round === rec.id;
    } catch {
      return false;
    }
  }

  // A copy the caller may change. Final and cancel items say where the answers are, and name only a file
  // that holds them: the copy next to the spec while it names this round (another round of the spec may
  // have replaced it), else answers.json in the round dir, else no file. The brief follows the answers:
  // the one beside the spec goes with this round's copy (written before it), else the round dir's.
  function deliverable(rec, item) {
    if (!item) return null;
    const out = structuredClone(item);
    if (FINAL_KINDS.has(out.kind) && out.payload && typeof out.payload === "object") {
      const mine = copied(rec) && copyOwner(rec) === "mine";
      const own = holds(ownAnswers(rec), rec);
      const problems = [];
      if (copied(rec) && !mine) problems.push(own ? notMine(rec) : `the answers next to the spec file (${rec.meta.outPath}) are not this round's`);
      if (!mine && !own) problems.push(`this round's answers are in no file (${ownAnswers(rec)} could not be written); they are only in this reply`);
      const warning = rec.saved?.warning || problems.join("; ");
      const payload = { ...out.payload, file: mine ? rec.meta.outPath : own ? ownAnswers(rec) : undefined, ...(own ? { answersFile: ownAnswers(rec) } : {}), ...(copied(rec) ? { copyFile: rec.meta.outPath } : {}) };
      if (!mine && payload.briefFile) payload.briefFile = existsSync(ownBrief(rec)) ? ownBrief(rec) : undefined;
      if (warning) payload.warning = warning;
      for (const key of ["file", "briefFile"]) if (payload[key] === undefined) delete payload[key];
      out.payload = payload;
    }
    return out;
  }

  // Not an outbox item: derived here, so an agent waiting on a round the user dismissed is told at once.
  // Nothing is appended after `dismissed`, so its seq is the last one.
  const dismissal = (rec) => ({ seq: rec.state.lastSeq, kind: "dismissed", payload: structuredClone(rec.state.result) });

  // What a waiter gets now, or null. A batch is cut here: when one is due and a waiter that takes
  // events is there to receive it, so answers given while no agent listens arrive as one batch.
  function take(rec, events) {
    const state = rec.state;
    if (FINAL.has(state.status)) return deliverable(rec, finalItem(state));
    if (state.status === "dismissed") return dismissal(rec);
    if (state.status !== "pending") return null;
    const [first] = pendingItems(state, { events });
    if (first) return deliverable(rec, first);
    if (events && state.live) return takeLive(rec);
    if (!events || !batchReady(state)) return null;
    append(rec, "batch", batchPayload(state));
    rec.idle = false;
    tell("deck", rec.round);
    return deliverable(rec, rec.state.outbox.at(-1));
  }

  // A live questions round: a batch of answers after LIVE_COUNT new ones, or LIVE_PAUSE_MS of quiet. A timer
  // wakes the held waiter when the pause is up. Seams for tests: DECIDE_LIVE_COUNT, DECIDE_LIVE_PAUSE_MS.
  function takeLive(rec) {
    clearTimeout(rec.liveTimer);
    const count = Math.max(1, Number(process.env.DECIDE_LIVE_COUNT) || LIVE_COUNT);
    const pauseMs = Number(process.env.DECIDE_LIVE_PAUSE_MS) >= 0 && process.env.DECIDE_LIVE_PAUSE_MS !== undefined ? Number(process.env.DECIDE_LIVE_PAUSE_MS) : LIVE_PAUSE_MS;
    const due = liveDue(rec.state, now(), { count, pauseMs });
    if (due === null) return null;
    if (due > 0) {
      rec.liveTimer = setTimeout(() => offer(rec), due + 5);
      rec.liveTimer.unref?.();
      return null;
    }
    const answers = pendingAnswers(rec.state);
    const spec = questionSpec(rec);
    const part = { ...spec, questions: spec.questions.filter((q) => answers[q.id]) };
    const total = spec.questions.length;
    append(rec, "batch", { answers, digest: digest(part, { answers }), answered: Object.keys(rec.state.answers ?? {}).filter((k) => rec.state.answers[k] && Object.keys(rec.state.answers[k]).length).length, total });
    return deliverable(rec, rec.state.outbox.at(-1));
  }

  // Something new for the held waiter: hand it over. What could not be handed over is tried again on
  // the next change (a batch that could not be saved is cut then).
  function offer(rec) {
    const w = rec.held;
    if (!w) return;
    let item = null;
    try {
      item = take(rec, w.events);
    } catch (err) {
      const what = err.status === 507 ? "the batch could not be saved, it is cut on the next try" : "the waiting agent's next item could not be prepared, it is tried again on the next change";
      warn(`decide: round ${rec.id}: ${what}: ${err.message}`);
    }
    if (item) release(rec, w, item);
  }

  function release(rec, w, value) {
    if (rec.held !== w) return;
    clearTimeout(w.timer);
    w.signal?.removeEventListener("abort", w.onAbort);
    rec.held = null;
    rec.lastWaiter = now();
    w.resolve(value);
    tell("change");
  }

  // The first item the agent has not acknowledged, or wait for one. One waiter is held per round:
  // a different waiter id supersedes it. A finished round answers at once, acknowledged or not.
  // signal (optional): an AbortSignal that frees the waiter when the agent's request goes away.
  function next(round, { waiter = "", events = false, timeoutMs = WAIT_MS, signal } = {}) {
    let rec;
    let ready;
    const id = String(waiter ?? "");
    try {
      rec = recOf(round);
      // First, so a held waiter gets the end of a round that the reopen brings back. Best effort: a
      // reader still gets what is in memory; a batch to cut needs the log and says 507.
      try {
        sync(rec);
      } catch {}
      if (rec.held) release(rec, rec.held, rec.held.id !== id ? { superseded: true } : null);
      rec.lastWaiter = now();
      ready = take(rec, events);
    } catch (err) {
      return Promise.reject(err);
    }
    if (ready) return Promise.resolve(ready);
    if (signal?.aborted) return Promise.resolve(null);
    // The agent came back without pushing: the page stops showing it as thinking (store memory, not logged).
    if (events && !rec.idle) {
      rec.idle = true;
      if (rec.state.swipe?.thinking) tell("deck", rec.round);
    }
    return new Promise((resolveWait) => {
      const w = { id, events, resolve: resolveWait };
      w.timer = setTimeout(() => release(rec, w, null), Math.max(1_000, Math.min(Number(timeoutMs) || WAIT_MS, WAIT_MS)));
      w.timer.unref?.(); // a held waiter never keeps the process alive
      if (signal) {
        w.signal = signal;
        w.onAbort = () => release(rec, w, null);
        signal.addEventListener("abort", w.onAbort, { once: true });
      }
      rec.held = w;
      tell("change");
    });
  }

  // The agent has every item up to seq. A seq not above the current one (or past the log) is ignored,
  // and so is any ack on a dismissed round: its item is derived, nothing is owed.
  function ack(round, seq, waiter) {
    const rec = recOf(round);
    sync(rec);
    if (rec.state.status === "dismissed") return;
    const upTo = Number(seq);
    const before = rec.state.acked;
    if (!Number.isInteger(upTo) || upTo <= before || upTo > rec.state.lastSeq) return;
    append(rec, "acked", { upTo, waiter: String(waiter ?? "") });
    if (rec.state.status === "answered" && delivered(rec) && !rec.receipt) {
      // The event log is authoritative for delivery, even on a full disk.
      rec.receipt = { receivedAt: new Date(now()).toISOString() };
      try { writeAtomic(join(rec.dir, "receipt.json"), JSON.stringify(rec.receipt), PRIVATE); }
      catch (err) { warn("decide: unable to save the receipt: " + err.message); }
    }
    if (rec.state.dialog.some((d) => d.askSeq !== null && d.askSeq > before && d.askSeq <= upTo)) tell("dialog", rec.round);
    if (rec.state.thread.some(m => m.from === "user" && m.seq > before && m.seq <= upTo)) tell("thread", rec.round);
    tell("change");
  }

  function report(round, input) {
    const rec = recOf(round);
    sync(rec);
    if (rec.state.status !== "answered" || rec.spec.browse) throw refuse("Only an answered final brief can receive a result.", 409);
    if (!delivered(rec)) throw refuse("Collect the final answers with wait and acknowledge them first.", 409);
    const result = checkResultReport(input, now());
    const before = rec.receipt?.report;
    if (before && ["text", "version", "check"].every(key => before[key] === result[key])) return before;
    const receipt = { receivedAt: rec.receipt?.receivedAt || result.at, report: result };
    writeAtomic(join(rec.dir, "receipt.json"), JSON.stringify(receipt), PRIVATE);
    rec.receipt = receipt;
    tell("change");
    return result;
  }

  // ---- 3.0 rounds that react: the view, the agent's patch, the user's restore and keep

  // The question round as it looks now (view.mjs); null for a swipe round. Recomputed per call: pure and cheap.
  function viewRec(rec) {
    if (["review", "visual"].includes(rec.meta.mode)) return null; // a review has no reacting view: nothing ghosts or goes stale
    if (rec.meta.mode === "swipe") return deckView(rec.state);
    return roundView(rec.spec, rec.state.trail ?? []);
  }

  // A swipe patch counts the cards on the user's screen as seen: logged first, so a replay agrees.
  function markStack(rec) {
    const seen = new Set(viewRec(rec).seen);
    const ids = stackCards(rec.state).filter((id) => !seen.has(id));
    if (ids.length) append(rec, "seen", { ids });
  }

  // A swipe patch's cards as a deck's: an added card normalized like a pushed one, a set merged into the
  // card and normalized whole, a brief as the deck keeps it. Errors refuse the patch (400, with the list).
  // The knob values a words item carries: a picture kept inline (a data URL, up to a few hundred KB) is named,
  // not copied into the agent's context; a stored upload stays as its path.
  const wordsValues = (values) =>
    Object.fromEntries(Object.entries(values ?? {}).map(([k, v]) => [k, typeof v === "string" && /^data:/i.test(v) ? "(a picture the user picked, kept inline)" : v]));

  function swipeOps(rec, ops) {
    const lang = rec.state.swipe.deck.lang;
    const specDir = rec.meta.specFile ? dirname(rec.meta.specFile) : rec.meta.top || rec.meta.project || process.cwd();
    const cards = new Map(rec.state.swipe.deck.cards.map((c) => [c.id, c]));
    const issues = [];
    const card = (raw, i) => {
      const out = normalizePatch({ add: [raw] }, { specDir, lang });
      issues.push(...out.issues.filter((x) => x.level === "error").map((x) => ({ level: "error", path: `ops[${i}]`, message: `${x.where}: ${x.message}` })));
      return out.patch.add[0];
    };
    const next = (Array.isArray(ops) ? ops : []).map((op, i) => {
      if (!op || typeof op !== "object") return op;
      if (op.add && typeof op.add === "object") {
        const raw = op.add.item ?? op.add.card ?? op.add.question;
        if (!raw || typeof raw !== "object") return op;
        const { item: _i, card: _c, question: _q, ...where } = op.add;
        return { ...op, add: { ...where, item: card(raw, i) } };
      }
      if (op.set && typeof op.set === "object" && cards.has(String(op.set.id ?? ""))) {
        const { rev: _r, ...was } = cards.get(String(op.set.id));
        // The stored card is normalized already (its media carry served forms the raw normalizer refuses), so
        // only what the op names is normalized: on a bare card of the same id, title and side labels, whose
        // normalized fields are then laid over the stored card. Media the op does not name stay as they were.
        const bare = { id: was.id, title: was.title, left: { label: was.left?.label ?? "" }, right: { label: was.right?.label ?? "" } };
        const { id: _id, ...named } = op.set;
        const base = card(bare, i);
        const mine = card({ ...bare, ...named }, i);
        const set = { ...was };
        for (const k of new Set([...Object.keys(mine), ...Object.keys(base)])) {
          if (k in named || JSON.stringify(mine[k]) !== JSON.stringify(base[k])) set[k] = mine[k];
        }
        return { ...op, set };
      }
      if ("brief" in op) {
        const add = (level, path, message) => {
          if (level === "error") issues.push({ level, path: `ops[${i}].${path}`, message });
        };
        return { ...op, brief: normalizeBrief(op.brief, { add }) };
      }
      return op;
    });
    if (issues.length) throw Object.assign(refuse(`patch refused: ${issues.map((e) => `${e.path}: ${e.message}`).join("; ")}`), { issues });
    return next;
  }
  const roundViewOf = (round) => viewOut(recOf(round));

  // The view as it leaves the store (the page, the patch tool): a knobs op's mockup path becomes the URL the
  // round serves it at. Every mockup a knobs op ever showed stays served while the round is open, so a
  // snapshot of the state before can go back to it.
  function viewOut(rec) {
    const view = viewRec(rec);
    if (!view) return view;
    const knobs = Object.keys(view.knobs ?? {}).length > 0;
    // The view's items keep local paths like spec.json; the page gets them published, as it gets the spec.
    const questions = rec.meta.mode !== "swipe" && Array.isArray(view.items);
    if (!knobs && !questions) return view;
    const pubItem = (q) => ({ ...roots.publishNode(q), ...(Array.isArray(q.options) ? { options: q.options.map(roots.publishNode) } : {}) });
    return owned(rec, () => ({
      ...view,
      ...(questions && {
        items: view.items.map((e) => (e?.item && typeof e.item === "object" ? { ...e, item: pubItem(e.item) } : e)),
        estimateMin: estimateMinutes(view.items.map((e) => e.item)),
      }),
      ...(knobs ? { knobs: knobsPreviews(view.knobs, rec.state.trail, (abs) => roots.publishDir(abs, { bridge: true })) } : {}),
    }));
  }

  // patch {ops, reason?, override?, keepAnswers?}: refused (400, with the list) when validatePatch finds errors.
  function patch(round, body = {}, reply) {
    const rec = recOf(round);
    sync(rec);
    const issuesOnly = Array.isArray(body.ops) && body.ops.length && body.ops.every(op => op?.upsertIssues !== undefined);
    if (!issuesOnly && rec.meta.mode === "review") throw refuse(`only upsertIssues is allowed here. Open a follow-up with review --previous ${rec.id}`, 409);
    if (!issuesOnly && (rec.meta.mode === "visual" || rec.spec.browse)) throw refuse("only upsertIssues is allowed here", 409);
    openOnly(rec);
    const swipe = rec.meta.mode === "swipe";
    const base = typeof body.base === "string" && isAbsolute(body.base) ? body.base : rec.meta.top || rec.meta.project;
    const p = { ops: swipe ? swipeOps(rec, body.ops) : resolveKnobsOps(body.ops, base), ...(body.reason != null ? { reason: String(body.reason) } : {}), ...(body.override === true ? { override: true } : {}), ...(body.keepAnswers === true ? { keepAnswers: true } : {}) };
    const issues = validatePatch(viewRec(rec), p, { leftOut: rec.spec.leftOut });
    const errors = issues.filter((i) => i.level === "error");
    if (errors.length) throw Object.assign(refuse(`patch refused: ${errors.map((e) => `${e.path}: ${e.message}`).join("; ")}`), { issues });
    p.ops = issueOps(rec.state.issues, p.ops, reply);
    const changed = p.ops.some(op => op.upsertIssues);
    if (swipe && !issuesOnly) markStack(rec);
    const event = append(rec, "patch", p);
    const view = issuesOnly ? null : viewOut(rec);
    if (changed) tell("round", rec.round, { seq: event.seq, patch: { issues: rec.state.issues, ...(!swipe && view && { view }) } });
    if (swipe && !issuesOnly) tell("deck", rec.round);
    else if (!changed) tell("view", rec.round, view, event.seq);
    tell("change");
    return { seq: event.seq, view, warnings: issues.filter((i) => i.level !== "error").map((i) => `${i.path}: ${i.message}`) };
  }

  function userMark(type, field) {
    return (round, id) => {
      const rec = recOf(round);
      sync(rec);
      openOnly(rec);
      const key = String(id ?? "");
      if (rec.meta.mode === "review") throw refuse("not for a review round", 409);
      if (!viewRec(rec).items.some((e) => e.id === key)) throw refuse(rec.meta.mode === "swipe" ? "unknown card" : "unknown question");
      const log = rec.state.swipe?.log;
      const event = append(rec, type, { [field]: key });
      const view = viewOut(rec);
      if (rec.meta.mode === "swipe") {
        tell("deck", rec.round);
        if (rec.state.swipe.log !== log) offer(rec);
      } else tell("view", rec.round, view, event.seq);
      return { seq: event.seq, view };
    };
  }
  const restore = userMark("restore", "id");
  const keep = userMark("keep", "qid");

  // The page saw these items (a question in view, a swipe card shown): {seq, added}. Ids the view has
  // seen already, or does not know, are dropped; nothing new logs nothing. The view's shape does not
  // move with what was seen, so the page hears nothing back.
  const SEEN_MAX = 500;
  function seen(round, ids) {
    const rec = recOf(round);
    sync(rec);
    openOnly(rec);
    if (!Array.isArray(ids)) throw refuse("ids must be a list");
    if (rec.meta.mode === "review") return { seq: rec.state.lastSeq, added: 0 };
    const view = viewRec(rec);
    const known = new Set(view.items.map((e) => e.id));
    const had = new Set(view.seen);
    const fresh = [...new Set(ids.slice(0, SEEN_MAX).map((id) => String(id ?? "")))].filter((id) => known.has(id) && !had.has(id));
    if (!fresh.length) return { seq: rec.state.lastSeq, added: 0 };
    const before = shapeOf(view);
    const event = append(rec, "seen", { ids: fresh });
    if (rec.meta.mode !== "swipe") viewMoved(rec, before, event.seq);
    return { seq: event.seq, added: fresh.length };
  }

  // ---- views

  const listening = (round) => listeningRec(recOf(round));

  // `thinking` is the state's, unless an agent came back with nothing to deliver since the last batch.
  function swipeView(round) {
    const rec = recOf(round);
    const view = viewOf(rec.state);
    if (!view) return view;
    // 3.0: what the page needs of the deck's view: ghosts, changed and new cards, answers to check.
    const dv = deckView(rec.state);
    // "was" is the card's title only: the card itself holds local paths the page is not served.
    const items = dv.items.filter((e) => e.state !== "normal").map(({ id, state, reason, was }) => ({ id, state, reason, was: was ? { title: was.title } : null }));
    return { ...structuredClone(view), thinking: view.thinking && !rec.idle, view: structuredClone({ items, ghosts: dv.ghosts, stale: dv.stale, staleReasons: dv.staleReasons, seen: dv.seen }) };
  }

  const publicDialog = (round) => dialogOut(recOf(round));

  // Files the user attached to this round: path → {url, name, type}. Served while the round is open.
  const files = (round) => {
    const rec = recOf(round);
    return owned(rec, () => Object.fromEntries(Object.entries(rec.state.files).filter(([p]) => existsSync(p)).map(([p, f]) => [p, { url: roots.publishFile(p), name: f.name, type: f.mime }])));
  };

  // ---- the inbox: open rounds of every project, the one to answer first on top

  // answered / total as the page counts them (logic.js progressOf): visible questions counted, a flag
  // beside the answer (later, none) counting one too; a deck counts its answered cards.
  function progressOf(rec) {
    if (rec.spec.browse) return { browse: true, answered: null, total: rec.state.issues.length };
    if (rec.meta.mode === "visual") {
      const { checks, taskDecisions } = rec.state.visual;
      return { answered: rec.spec.tasks.filter(t => checks[t.id] || taskDecisions?.[t.id]).length, total: rec.spec.tasks.length };
    }
    if (rec.meta.mode === "review") return { answered: rec.spec.chapters.filter((c) => rec.state.review.read[c.id]).length, total: rec.spec.chapters.length };
    if (rec.meta.mode === "swipe") {
      const { deck, answers } = rec.state.swipe;
      const cards = liveCards(deck);
      return { answered: cards.filter((c) => answers[c.id]).length, total: cards.length };
    }
    // A moved question stays on the page for Restore, outside the progress count.
    const view = viewRec(rec);
    const ghosts = new Set(view.ghosts.map(g => g.id));
    const { questions } = questionSpec(rec, view);
    try {
      const full = pageAnswers(rec, questions);
      const restored = shownByUserOrAgent(view);
      const counted = questions.filter((q) => !ghosts.has(q.id) && isVisible(q, full, restored));
      return { answered: counted.filter((q) => rec.state.flags[q.id] || isCounted(q, full[q.id])).length, total: counted.length };
    } catch {
      return { answered: 0, total: questions.length };
    }
  }

  const stakesOf = (rec) => ((rec.meta.mode === "review" ? rec.spec.chapters.some((c) => c.risk === "high") : itemsOf(rec).some((q) => q.stakes === "high")) ? "high" : null);
  const nameOf = (root) => basename(String(root || "")) || String(root || "");

  // Not older first: high stakes, then the longest waiting (oldest first); then the older group, the
  // same way. Older: no agent has listened for a day (the last waiter, or the last thing the agent did).
  function inbox() {
    const t = now();
    const rows = pendingRecs().map((rec) => {
      const listens = listeningRec(rec);
      const heard = Math.max(rec.lastWaiter || 0, rec.state.agentAt || 0);
      const createdAt = Date.parse(rec.meta.createdAt);
      return {
        id: rec.id,
        project: rec.meta.project,
        projectName: nameOf(rec.meta.top || rec.meta.project),
        title: rec.state.title,
        mode: rec.meta.mode,
        ...progressOf(rec),
        listening: listens,
        stakes: stakesOf(rec),
        ...(rec.spec.blockedStep && { blockedStep: rec.spec.blockedStep }),
        createdAt,
        waitingSince: createdAt,
        older: !listens && t - heard > OLDER_MS,
      };
    });
    const order = (a, b) => Number(a.older) - Number(b.older) || Number(!!b.blockedStep) - Number(!!a.blockedStep) || Number(b.stakes === "high") - Number(a.stakes === "high") || a.waitingSince - b.waitingSince || a.id.localeCompare(b.id);
    return { rounds: rows.sort(order) };
  }

  const summary = () => ({
    rounds: pendingRecs().map((r) => ({
      id: r.id,
      title: r.state.title,
      mode: r.meta.mode,
      createdAt: Date.parse(r.meta.createdAt),
      count: countOf(r),
      ...(r.spec.browse && { browse: true, answered: null }),
      live: r.meta.live,
      waiting: r.held !== null,
      listening: listeningRec(r),
      project: r.meta.project,
      stakes: stakesOf(r),
      ...(r.spec.blockedStep && { blockedStep: r.spec.blockedStep }),
    })),
    // Answers not picked up yet: the page shows whether the agent is still around to take them.
    history: [...recs.values()]
      .filter((r) => FINAL.has(r.state.status))
      .map((r) => ({ r, at: String(r.state.result?.submittedAt ?? "") }))
      .sort((a, b) => b.at.localeCompare(a.at))
      .slice(0, HISTORY)
      .map(({ r, at }) => {
        const entry = { id: r.id, title: r.state.title, status: r.state.status, at, digest: r.state.result?.digest || "", delivered: delivered(r), ...(r.receipt?.report && { report: r.receipt.report }), project: r.meta.project };
        return entry.delivered ? entry : { ...entry, listening: listeningRec(r) };
      }),
  });

  // Frees every held waiter and closes the logs; the store is not used after this.
  function close() {
    for (const rec of recs.values()) {
      if (rec.held) release(rec, rec.held, null);
      try {
        rec.log.close();
      } catch {}
    }
    recs.clear();
  }

  // "I have N minutes": the spec keeps the questions that fit; the rest are listed as left out. Saved with the round.
  function refit(round, minutes) {
    const rec = recOf(round);
    sync(rec);
    openOnly(rec);
    const { kept, leftOut } = fitBudget(questionSpec(rec).questions, minutes * 60);
    const spec = {
      ...rec.spec,
      // Patched questions can refer to an earlier question as an insertion anchor.
      questions: hasPatches(rec) ? rec.spec.questions : kept,
      leftOut: [...(rec.spec.leftOut || []), ...leftOut.map(({ id, title }) => ({ id, title }))],
      budget: minutes,
      estimateMin: estimateMinutes(kept),
    };
    try {
      writeAtomic(join(rec.dir, "spec.json"), JSON.stringify(spec), PRIVATE);
    } catch (err) {
      throw diskError(err);
    }
    rec.spec = spec;
    rec.specPub = null;
    tell("change");
    return { kept: kept.length, leftOut: leftOut.length };
  }


  // ---- K8: "in words" on a tune question ("make it calmer")
  // With an agent listening: an outbox item `words` {qid, title, text, values} that wait hands out like a
  // request; the agent answers with a knobs patch. With none: the text is added to the question's note.
  // → { sent: true, seq } or { sent: false, note, seq }
  function words(round, { qid, text } = {}) {
    const rec = recOf(round);
    sync(rec);
    openOnly(rec);
    const q = questionOf(rec, qid, viewRec(rec));
    const { id } = q;
    const said = knobsWords(q, text, ASK_MAX);
    const answer = rec.state.answers[id];
    // A waiter held right now that takes no events (`ask` or `wait` on the command line without --live) never
    // gets the item: the words would sit in the outbox, so they become a note instead.
    const hears = rec.held ? rec.held.events === true : listeningRec(rec);
    if (hears && rec.state.status === "pending") {
      const event = append(rec, "words", { qid: id, title: q.title || id, text: said, values: wordsValues(knobsValuesNow(q, answer)) });
      offer(rec);
      return { sent: true, seq: event.seq };
    }
    const note = [typeof answer?.note === "string" ? answer.note.trim() : "", said].filter(Boolean).join("\n").slice(0, NOTE_TEXT_MAX);
    const out = saveAnswer(round, { qid: id, answer: { ...(answer ?? {}), note } });
    return { sent: false, note, seq: out.seq };
  }

  return { report, changeVisual, load, create, get, pending, summary, refit, inbox, files, saveDraft, saveAnswer, saveNote, saveFlag, saveUpload, ask, explain, swipeAnswer, push, deeper, finish, dismiss, next, ack, listening, swipeView, publicDialog, publicThread, message, pickMessage, hearing, close, roundView: roundViewOf, patch, restore, keep, words, seen, saveComment, removeComment, markRead, markCoverage, reviewView, reviewGroup, includeFiles, reviewFile, reviewNewer, reviewDelivery, answerDecision, decideFinding, markResolution };
}
