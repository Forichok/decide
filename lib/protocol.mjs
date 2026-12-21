// protocol.mjs — the version of the conversation between a decide client and
// the home's server. A server speaks its own protocol and the one before it, so
// a client one step behind keeps working while the server is upgraded.

// v4 adds issue catalogues, browse rounds and live issue patches. A v3 server
// cannot display or preserve them. v3 clients can still use a v4 server.
export const PROTOCOL = 4;

export const speaks = (server, client) => client === server || client === server - 1;
