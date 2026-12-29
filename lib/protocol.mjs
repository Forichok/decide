// protocol.mjs — the version of the conversation between a decide client and
// the home's server. A server speaks its own protocol and the one before it, so
// a client one step behind keeps working while the server is upgraded.

// v5 adds release-aware handover. A v4 server only yields to a higher
// protocol, even after the host has removed the files it serves.
export const PROTOCOL = 5;

export const speaks = (server, client) => client === server || client === server - 1;

// Only compare stable releases. Unknown versions and development builds
// retain the protocol-only rule, so two clients cannot replace each other.
const stable = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;

export function shouldHandOver(server, version, client, next) {
  if (!Number.isInteger(client)) return false;
  if (client !== server) return client > server;
  if (server < 5 || typeof version !== "string" || typeof next !== "string" || !stable.test(version) || !stable.test(next)) return false;
  const a = version.split(".").map(Number);
  const b = next.split(".").map(Number);
  if (!a.every(Number.isSafeInteger) || !b.every(Number.isSafeInteger)) return false;
  const i = a.findIndex((part, i) => part !== b[i]);
  return i !== -1 && b[i] > a[i];
}
