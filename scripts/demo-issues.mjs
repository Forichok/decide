// Run with node scripts/demo-issues.mjs. Only the scratch repository is written.
// A fictional MCP request loses its response just after the server creates an issue.
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { startServer } from "./harness.mjs";

const server = await startServer({ name: "decide-issues" });
const stop = async () => { await server.stop(); process.exit(); };
process.once("SIGINT", stop);
process.once("SIGTERM", stop);

async function demo() {
  const { project } = server;
  const git = (...args) => execFileSync("git", ["-c", "user.name=Demo", "-c", "user.email=demo@example.invalid",
    "-c", "commit.gpgsign=false", "-c", "core.hooksPath=/dev/null", ...args], { cwd: project, encoding: "utf8" }).trim();
  git("init", "-q", "-b", "main");
  function commit(source, message) {
    server.write("transport.js", source);
    git("add", "transport.js");
    git("commit", "-qm", message);
    return git("rev-parse", "HEAD");
  }
  const base = commit("export function reconnect(call, client) {\n  return client.send(call);\n}\n", "Repeat the request");
  const head = commit("export async function reconnect(call, client) {\n  const saved = await client.result(call.id);\n  if (saved) return saved;\n  return { status: 'unknown', id: call.id };\n}\n", "Look up the original call");
  const browse = server.readSpec("examples/issues.questions.json");
  server.copy("examples/issues.assets");
  const screenshot = "issues.assets/after.png";
  const image = "data:image/png;base64," + readFileSync(join(project, screenshot)).toString("base64");
  browse.issues[0].attachments.push({ name: "Ответ после переподключения", image });
  const key = "JD-4488";
  const { issues, lang } = browse;
  const tasks = await server.open(browse, { live: true });
  const ask = await server.open({
    title: "Пилот MCP в JD", lang, issues, issueRefs: ["TB-14"],
    questions: [{ id: "pilot", title: "Что проверим до запуска?", why: "Успеем провести один тест с отключением сети.",
      issueRefs: [key], options: [
        { id: "reconnect", label: "Ответ после переподключения", issueRefs: ["JD-4502"], then: "Проверим, что запись одна.", recommended: "Так поймаем повторное создание задачи." },
        { id: "cursor", label: "Восстановление поиска", issueRefs: ["jd-mcp#87"], then: "Сверим список задач до и после обрыва." },
      ] }],
  }, { live: true });
  await server.explain(ask, undefined, "Клиенту понадобится исходный номер вызова. Вот связанная задача из Trailby.", { issueRefs: ["TB-14"] });
  const swipe = await server.open({
    title: "План работ по MCP", goal: "Выбрать задачи для пилота JD", issues, lang,
    cards: [
      [key, "Проверять результат вызова перед повторной отправкой?", "Трекер может успеть создать задачу до обрыва связи. Если повторить запрос вслепую, появится дубликат."],
      ["TB-14", "Сохранять номер вызова при переподключении?", "По этому номеру клиент сможет найти исходную операцию даже после разрыва связи."],
      ["CM-42", "Сверить список меток MCP до запуска пилота?"],
      ["JD-4491", "Показывать причину отказа в доступе?", "Сейчас истёкшая сессия и отсутствие прав выглядят одинаково. В одном случае нужно войти снова, в другом — запросить доступ."],
      ["сводка/доступ/май", "Выяснить, кто открывает доступ к архиву?", "Старые задачи переехали из JD в отдельный раздел."],
    ].map(([ref, title, tldr], i) => ({
      id: "item-" + i, title, tldr, issueRefs: [ref], left: "Отложить", right: "В план",
      then: "Выбор попадёт в план пилота. Статус задачи в трекере сохранится.",
    })),
  }, { mode: "swipe" });
  const open = async (mode, content) => {
    const spec = { lang, issues, ...content };
    const file = mode + ".json";
    server.write(file, JSON.stringify(spec, null, 2));
    return (await server.must("POST", "/api/rounds", { mode, spec, project, base, head, specFile: join(project, file), open: false })).id;
  };
  const review = await open("review", {
    title: "Повторное подключение MCP", summary: "Клиент запрашивает результат по номеру вызова.",
    reviewers: { none: "Учебный пример с двумя локальными коммитами." },
    chapters: [{ id: "result", title: "Поиск исходного ответа", summary: "Если ответ ещё неизвестен, клиент ждёт решения пользователя.",
      hunks: ["transport.js"], issueRefs: [key] }],
  });
  const visual = await open("visual", {
    title: "Консоль MCP", summary: ["Клиент показывает ключ созданной задачи после восстановления связи."],
    tasks: [{ id: "resume", title: "Найти задачу после обрыва связи", issueRefs: [key],
      beforeText: "Клиент просил повторить запрос.", afterText: "Консоль показывает ссылку на уже созданную задачу.",
      steps: ["Отключить сеть после создания задачи.", "Восстановить соединение."], expected: "Появится ключ JD-4552.",
      evidence: [{ id: "response", label: "Ответ на один и тот же вызов", viewport: "586 × 320", theme: "light",
        fixture: "JD / cf-842", state: "reconnected", before: { image: "issues.assets/before.png" }, after: { image: screenshot } }],
    }],
  });
  for (const [mode, id] of Object.entries({ tasks, ask, swipe, review, visual })) {
    console.log(mode, server.url(id).replace("/#", "/?lang=ru#"));
  }
  console.log("Synthetic data. No agent is connected. Press Ctrl+C to stop the demo.");
}

try { await demo(); }
catch (error) { await server.stop(); throw error; }
