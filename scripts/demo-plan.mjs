#!/usr/bin/env node
// A disposable project with a scripted agent. Only this process writes its
// plan.md. The page, draft, revisions, wait, ack and receipt are real decide.
import { mkdtempSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { once } from "node:events";
import { startServer } from "../lib/server.mjs";
import { prepareSpec, formatIssues } from "../lib/prepare.mjs";
import { api, waitNext, ack } from "../lib/client.mjs";

const { values } = parseArgs({ options: {
  lang: { type: "string", default: /^ru/i.test(process.env.LANG || "") ? "ru" : "en" },
  compare: { type: "boolean" },
} });
if (!["en", "ru"].includes(values.lang)) throw new Error("Use --lang en or --lang ru.");
const lang = values.lang;
const say = (en, ru) => lang === "ru" ? ru : en;
const draft = say("- Save drafts of any length.", "- Сохранять черновик любой длины.");
const initial = [
  say("## Publishing", "## Публикация"),
  say("- Allow notes up to 60 words, inclusive.", "- Разрешить публикацию заметки до 60 слов включительно."),
  draft,
  say("- Show a word count next to Publish.", "- Показывать счётчик слов возле кнопки «Опубликовать»."),
].join("\n");
const hint = say(
  "This is a scripted demo. Change 60 to 80, send the edit, then check whether the other two rules survived.",
  "Это учебный пример. Замените 60 на 80, отправьте правку и проверьте, остались ли оба соседних условия.",
);
const folder = realpathSync(mkdtempSync(join(tmpdir(), "decide-plan-")));
const home = join(folder, "home"), project = join(folder, "notes"), file = join(project, "plan.md");
process.env.DECIDE_HOME = home;
process.env.DECIDE_NOTIFY = "0";

const controller = new AbortController();
const { signal } = controller;
for (const name of ["SIGINT", "SIGTERM"]) process.once(name, () => controller.abort());
const stop = setTimeout(() => controller.abort(), 60 * 60_000);
let server;
const post = (path, body) => api(server, "/api/rounds" + path, { method: "POST", body });

async function open(text, previous, replies) {
  const match = /(?:up to |до )(\d+) (?:words\b|слов)/.exec(text);
  const example = match && Number.isSafeInteger(Number(match[1])) ? {
    ...(text.indexOf(match[0]) === text.lastIndexOf(match[0]) && { anchor: match[0] }),
    label: say("Note length", "Длина заметки"), unit: say("words", "слов"), limit: Number(match[1]),
    allowed: say("Ready to publish.", "Можно опубликовать."),
    above: say("Publishing is unavailable.", "Публикация недоступна."),
  } : null;
  const raw = {
    lang, task: say("Note editor", "Редактор заметок"), title: say("Publishing · Demo", "Публикация · Пример"),
    questions: [{ id: "publish", type: "plan", title: say("When can I publish a note?", "Когда можно опубликовать заметку?"),
      plan: { text, ...(previous && { previous, replies }), ...(example && { example }) },
    }],
  };
  const { spec, errors } = await prepareSpec(raw, { specDir: project, shots: false });
  if (errors.length) throw new Error(formatIssues(errors));
  const { id } = await post("", { project, raw, spec, live: true, open: false });
  return id;
}

async function collect(id) {
  while (!signal.aborted) {
    const item = await waitNext(server, id, { events: true, signal });
    if (!item) continue;
    if (item.kind === "dismissed") return;
    await ack(server, id, item.seq);
    if (item.kind === "final") return item.payload.answers?.publish;
    if (item.kind === "ask" || item.kind === "message") {
      const { ask, message } = item.payload;
      await post("/" + id + "/explain", {
        askId: (ask || message).id, question: ask?.question, text: hint,
      });
    }
  }
}

async function run() {
  mkdirSync(project);
  writeFileSync(file, initial);
  server = await startServer({ home, port: 0, embedded: true, openUrl: () => {} });
  if (!server) throw new Error("Cannot start the demo server.");
  console.log(say("Temporary project. Ctrl+C removes it. Stops in one hour.",
    "Временный проект удалится по Ctrl+C или через час."));
  console.log(file);
  if (!values.compare) console.log(hint);
  let text = initial;
  let id = await open(text);
  for (let revision = 1; !signal.aborted; revision++) {
    if (values.compare && revision === 1) {
      // Skip directly to the comparison using an answer in the demo project.
      const start = initial.indexOf("60");
      const edits = [{ id: "limit", start, end: start + 2, quote: "60", replacement: "80" }];
      await post("/" + id + "/submit", { answers: { publish: { planAction: "revise", edits } } });
    } else {
      console.log("http://127.0.0.1:" + server.port + "/?lang=" + lang + "#r=" + id);
    }
    const answer = await collect(id);
    if (!answer?.planAction || signal.aborted) return;
    const report = (message, n) => post("/" + id + "/report", { text: message, version: "plan.md · " + n });
    if (answer.planAction === "approve") {
      const approved = say("Plan approved. No product code was changed.", "План согласован. Код приложения не менялся.");
      await report(approved, revision);
      console.log(approved);
      return;
    }
    if (readFileSync(file, "utf8") !== text) throw new Error("plan.md changed outside this demo. Nothing was overwritten.");
    let next = text;
    for (const edit of [...answer.edits].sort((a, b) => b.start - a.start)) {
      if (edit.replacement != null) next = next.slice(0, edit.start) + edit.replacement + next.slice(edit.end);
    }
    // The exercise has one intentional omission. Never drop other user edits.
    if (revision === 1 && next === initial.replace("60", "80"))
      next = next.replace(draft + "\n", "");
    const valid = next.trim() && next.length <= 64000;
    if (!valid) next = text;
    const replies = answer.edits.map(edit => {
      const applied = valid && edit.replacement != null;
      const detail = !valid ? say("The plan must contain 1–64,000 characters.", "В плане должно остаться от 1 до 64 000 знаков.")
        : !applied ? say("A person needs to read this comment.", "Комментарий нужно обсудить с человеком.")
        : edit.comment ? say("Applied the replacement. The comment is open.", "Внёс замену. Комментарий остался открытым.")
        : say("Applied your edit to plan.md.", "Внёс правку в plan.md.");
      return { id: edit.id, status: applied && !edit.comment ? "addressed" : "open", detail };
    });
    writeFileSync(file, next);
    const nextId = await open(next, id, replies);
    await report(say("The next draft is ready to review.", "Следующая редакция готова для сверки."), revision + 1);
    id = nextId;
    text = next;
  }
}

try {
  await run();
  if (!signal.aborted) await once(signal, "abort");
} finally {
  clearTimeout(stop);
  server?.stop();
  rmSync(folder, { recursive: true, force: true });
}
