import { issueCards } from "../issues/index.js";

export function render(node, ctx, env) {
  return issueCards(node, { compact: env.compact });
}
