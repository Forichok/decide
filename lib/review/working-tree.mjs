// An opt-in HEAD → working directory review. Only the nominated files are
// read. The patch and the full-file viewer use the very same immutable bytes.
import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { lstat, mkdir, mkdtemp, open, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { changedFiles, checkPath, compareCopies, currentBranch, originalBytes, refusal, resolveCommit } from "../git.mjs";
import { parsePatch, patchStats } from "./patch.mjs";

const MAX_BYTES = 64 * 1024 * 1024;
const absent = "000000";
const regular = mode => mode === absent || mode === "100644" || mode === "100755";
export const conflict = message => Object.assign(new Error(message), { status: 409, user: true });

export function scopeOf(input) {
  if (!input || typeof input !== "object" || Array.isArray(input) ||
      Object.keys(input).some(k => !["files", "mixed", "version"].includes(k)))
    throw refusal("workingTree takes files, mixed and version.");
  const { files, mixed = [], version } = input;
  for (const list of [files, mixed]) {
    if (!Array.isArray(list) || list.some(p => typeof p !== "string" || !p.trim()) || new Set(list).size !== list.length)
      throw refusal("Use unique file paths relative to the project root.");
  }
  if (!files.length || files.length > 500) throw refusal("Select 1–500 changed files for this review.");
  if (mixed.some(name => !files.includes(name))) throw refusal("Mixed files must be part of this review.");
  if (version !== undefined && (typeof version !== "string" || !/^[a-f0-9]{64}$/.test(version)))
    throw refusal("Use the working tree version returned by outline.");
  return { files, ...(mixed.length ? { mixed } : {}), ...(version && { version }) };
}

function allowed(top, path) {
  if (/[\x00-\x1f\x7f\\\uFFFD]/.test(path) || path.split("/").some(part => part.toLowerCase() === ".git")) return false;
  try { return checkPath(top, path) === path; } catch { return false; }
}

// Only a passive page refresh may use the metadata from a recent full
// comparison. Keep no file contents here. Approvals, delivery and changes
// to the selection always read the bytes again.
const displayed = new WeakMap();
const stamp = stat => [stat.dev, stat.ino, stat.mode, stat.size, stat.mtimeMs, stat.ctimeMs].join(":");
async function unchanged(top, meta) {
  const prior = displayed.get(meta);
  if (!prior || prior.top !== top || performance.now() - prior.at > 30_000) return false;
  for (const [path, saved] of prior.stamps) {
    const name = resolve(top, path);
    try {
      if (stamp(await lstat(name)) !== saved || await realpath(name) !== name) return false;
    } catch (error) {
      if (error.code !== "ENOENT" || saved != null) return false;
    }
  }
  return true;
}

async function currentFile(top, path, budget) {
  if (!allowed(top, path)) throw refusal("Unsupported working tree path.");
  const name = resolve(top, path);
  try {
    if (await realpath(name) !== name || !(await lstat(name)).isFile())
      throw refusal("Select regular files only. Links and nested repositories cannot be included.");
    const fd = await open(name, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      const file = await fd.stat();
      if (!file.isFile() || await realpath(name) !== name) throw refusal("File path changed during review.");
      if (file.size > budget) throw refusal("Selected files exceed the 64 MB review limit.");
      const bytes = await fd.readFile();
      const last = await fd.stat();
      if (bytes.length !== file.size || file.mtimeMs !== last.mtimeMs || file.ctimeMs !== last.ctimeMs)
        throw conflict("A file changed during capture. Open a new review.");
      return { bytes, stamp: stamp(last), mode: file.mode & 0o111 ? "100755" : "100644" };
    } finally { await fd.close(); }
  } catch (error) {
    if (error.code === "ENOENT") return { bytes: null, mode: absent };
    if (error.status) throw error;
    throw refusal("Cannot read the selected file " + path + ".");
  }
}

// Include paths, order, base, permissions and the complete contents in the
// version. A change outside a hunk invalidates evidence for the snapshot too.
async function capture(top, base, paths) {
  const hash = createHash("sha256").update(base);
  const files = [];
  let budget = MAX_BYTES;
  for (const path of paths) {
    const { bytes, mode, stamp } = await currentFile(top, path, budget);
    hash.update(JSON.stringify([path, mode, bytes?.length ?? -1]));
    if (bytes) {
      hash.update(bytes);
      budget -= bytes.length;
    }
    files.push({ path, bytes, mode, stamp });
  }
  return { head: hash.digest("hex"), files, budget };
}

export async function workingNewer(top, meta, { display = false } = {}) {
  try {
    const base = await resolveCommit(top, "HEAD");
    if (base === meta.base) {
      const root = await realpath(top);
      if (display && await unchanged(root, meta)) return null;
      const { head, files } = await capture(root, base, meta.workingTree.files);
      if (head !== meta.head) {
        displayed.delete(meta);
        return { head, workingTree: true };
      }
      if (display) displayed.set(meta, {
        top: root, at: performance.now(), stamps: files.map(file => [file.path, file.stamp]),
      });
      return null;
    }
    if (base) return { head: base, workingTree: true };
  } catch {}
  return { head: "unknown", workingTree: true, unavailable: true };
}

const save = (dir, side, id, bytes, mode) => bytes && writeFile(join(dir, side, id), bytes, { mode: mode === "100755" ? 0o700 : 0o600, flag: "wx" });

// Numbered names keep the owner's proposed order and avoid any path from a
// request in the temporary tree. Rewrite headers only, never changed lines.
function nameFiles(patch, rows) {
  return patch.split(/(?=^diff --git )/m).map(chunk => {
    const split = chunk.indexOf("\n@@ ");
    const headers = split === -1 ? chunk : chunk.slice(0, split);
    const hunks = split === -1 ? "" : chunk.slice(split);
    return headers.replace(/^(diff --git [ab]\/(\d+) [ab]\/\2|--- a\/(\d+)|\+\+\+ b\/(\d+)|Binary files (?:[ab]\/\d+|\/dev\/null) and (?:[ab]\/\d+|\/dev\/null) differ)$/gm,
    (line, _, pair, removed, added) => {
      if (!pair && !removed && !added) return "Binary files differ";
      const file = rows[Number(pair || removed || added)].path;
      const a = JSON.stringify("a/" + file);
      const b = JSON.stringify("b/" + file);
      if (pair) return "diff --git " + a + " " + b;
      return removed ? "--- " + a : "+++ " + b;
    }) + hunks;
  }).join("");
}

export async function workingSnapshot({ top, workingTree, base, head, previous, now = Date.now }) {
  if (base || head || previous) throw refusal("For workingTree omit base, head and previous. It compares with HEAD.");
  const scope = scopeOf(workingTree);
  top = await realpath(top);
  const commit = await resolveCommit(top, "HEAD");
  if (!commit) throw refusal("Working tree review needs a HEAD commit.");
  const changed = await changedFiles(top, commit);
  const offered = [...changed].filter(([path, m]) => allowed(top, path) && regular(m.before) && regular(m.after)).map(([p]) => p);
  const available = new Set(offered);
  for (const path of scope.files) {
    if (!available.has(path)) throw refusal("Choose a changed regular file in this project: " + path);
  }
  const captured = await capture(top, commit, scope.files);
  if (scope.version && captured.head !== scope.version) throw conflict("Selected files changed since outline. Check the current version.");
  const dir = await mkdtemp(join(tmpdir(), "decide-review-"));
  let patch;
  const contents = [];
  try {
    await mkdir(join(dir, "a"), { mode: 0o700 });
    await mkdir(join(dir, "b"), { mode: 0o700 });
    for (const [i, file] of captured.files.entries()) {
      const { before, after } = changed.get(file.path);
      if ((after === absent) !== (file.bytes === null)) throw conflict("File changed during capture. Refresh the outline.");
      const old = before === absent ? null : await originalBytes(top, commit, file.path, scope.files);
      captured.budget -= old?.length || 0;
      if (captured.budget < 0) throw refusal("Selected files exceed the 64 MB review limit.");
      const id = String(i).padStart(4, "0");
      await save(dir, "a", id, old, before);
      await save(dir, "b", id, file.bytes, file.mode);
      contents.push({ path: file.path, old: old?.toString("base64") ?? null, new: file.bytes?.toString("base64") ?? null });
    }
    patch = nameFiles(await compareCopies(dir), captured.files);
  } finally { await rm(dir, { recursive: true, force: true }); }
  const files = parsePatch(patch);
  if (files.length !== scope.files.length || files.some((f, i) => f.path !== scope.files[i]))
    throw conflict("The selected files changed or have no visible diff. Refresh the outline.");
  const meta = {
    format: 1, at: new Date(now()).toISOString(), base: commit, baseTip: commit, baseRef: "HEAD",
    head: captured.head, headRef: "working tree", branch: await currentBranch(top), dirty: false,
    stats: patchStats(files),
    workingTree: { files: scope.files, mixed: scope.mixed || [], other: offered.filter(p => !scope.files.includes(p)).sort() },
  };
  if (await workingNewer(top, meta)) throw conflict("Files changed during capture. Refresh the outline.");
  const issues = meta.workingTree.mixed.map(file => ({ level: "warn", where: file, message: "Includes edits for other tasks. Review the entire file." }));
  return { meta, patch, contents, issues };
}
