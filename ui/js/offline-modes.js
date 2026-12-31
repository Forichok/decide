// The exported page boots through the same entry point as the local server.
// An offline question round has no live deck, Git snapshot or visual evidence.
function unavailable() {
  throw new Error("Open this round on its decide server.");
}
export { unavailable as mountSwipe, unavailable as mountReview, unavailable as mountVisual, unavailable as visualSummary };
