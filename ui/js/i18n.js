// i18n.js — the page language. `?lang=en|ru` wins, then the browser's first
// language: Russian gets Russian, everything else English. The questions
// themselves stay in whatever language the agent wrote them.

import en from "./lang/en.js";
import ru from "./lang/ru.js";

function pick() {
  const forced = new URLSearchParams(globalThis.location?.search).get("lang");
  if (forced === "en" || forced === "ru") return forced;
  return /^ru\b/i.test(globalThis.navigator?.languages?.[0] || globalThis.navigator?.language || "") ? "ru" : "en";
}

export const lang = pick();
const dict = lang === "ru" ? ru : en;
const mac = /mac|iphone|ipad/i.test(globalThis.navigator?.userAgentData?.platform || globalThis.navigator?.platform || globalThis.navigator?.userAgent || "");

// Shortcuts are written with ⌘ and become Ctrl+ off the Mac.
export const shortcut = (s) => (mac ? s : s.replace(/⌘/g, "Ctrl+"));

// t("key", ...args): a string, or a function of args for counts and names.
export function t(key, ...args) {
  const v = dict[key] ?? en[key] ?? key;
  return shortcut(typeof v === "function" ? v(...args) : v);
}
