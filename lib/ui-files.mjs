import { accessSync, constants, readdirSync, readFileSync, realpathSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const UI_DIR = fileURLToPath(new URL("../ui/", import.meta.url));
export const UI_REAL = realpathSync.native(UI_DIR);
const entryPoints = [join(UI_REAL, "index.html"), join(UI_REAL, "js", "main.js")];

// An agent can start in a partly replaced directory. Check on disk before
// asking a working server to leave, even when this process has a snapshot.
export function uiInstalled() {
  try {
    return entryPoints.every((file) => {
      if (realpathSync.native(file) !== file) return false;
      const stat = statSync(file);
      if (!stat.isFile() || !stat.size) return false;
      accessSync(file, constants.R_OK);
      return true;
    });
  } catch {
    return false;
  }
}

// The host can remove a plugin directory while the browser is still using
// it. Keep one copy of the bundled page, never project or uploaded files.
// Load on server election or export. Importing the CLI or MCP stays cheap.
let bundled;
export function bundledUi() {
  if (bundled) return bundled;
  const files = new Map();
  function read(dir) {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.name.startsWith(".") || entry.isSymbolicLink()) continue;
      const file = join(dir, entry.name);
      if (realpathSync.native(file) !== file) continue;
      if (entry.isDirectory()) read(file);
      else if (entry.isFile() && /\.(?:css|html|js|svg|webmanifest)$/.test(file)) files.set(file, readFileSync(file));
    }
  }
  read(UI_REAL);
  if (!entryPoints.every((file) => files.get(file)?.length)) throw new Error("Missing decide page or script. Reload the plugin.");
  bundled = files;
  return files;
}

export function uiBytes(...parts) {
  const bytes = bundledUi().get(join(UI_REAL, ...parts));
  if (!bytes) throw new Error("Missing bundled UI file " + parts.join("/"));
  return bytes;
}
