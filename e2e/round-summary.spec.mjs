import { test, expect } from "@playwright/test";
import { startDecide, spec, writeFile } from "./helpers.mjs";
import { card, openRound } from "./ui.mjs";

const names = ["Первая орбита", "После заката", "Точка света", "Ночной круг"];
const versus = {
  id: "names",
  type: "versus",
  title: "Как назовём первый показ?",
  why: "Название войдёт в программу.",
  options: names.map((label, index) => ({ id: String(index + 1), label })),
};
const pairs = [
  { a: "1", b: "2", pick: "1" },
  { a: "3", b: "4", pick: "3" },
  { a: "1", b: "3", pick: "1" },
];

let d;
test.beforeAll(async () => {
  d = await startDecide({ name: "round-summary" });
  writeFile(d.project, "poster.svg", '<svg xmlns="http://www.w3.org/2000/svg" width="300" height="120"><rect width="300" height="120" fill="#151d59"/></svg>');
});
test.afterAll(async () => d?.stop());

test("versus never shows literal null or false between its controls", async ({ page }) => {
  const id = await d.open(spec({ lang: "ru", questions: [versus] }));
  await openRound(page, d, id);
  const control = card(page, "names").locator(".versus");
  await expect(control.locator(".vs-pair")).toBeVisible();
  expect.soft(await control.innerText()).not.toMatch(/\b(?:null|false)\b/);
  for (const pair of pairs) {
    await control.getByRole("button", { name: names[Number(pair.pick) - 1] }).click();
  }
  await expect(control.locator(".vs-order li").first()).toHaveText(names[0]);
  expect(await control.innerText()).not.toMatch(/\b(?:null|false)\b/);
});

test("Russian answer rows use display labels before and after sending", async ({ page }) => {
  const values = { twist: 106, frame: true, paper: "ultramarine" };
  const id = await d.open(spec({
    title: "Афиша ORBIT",
    lang: "ru",
    questions: [
      {
        id: "poster",
        type: "tune",
        title: "Как выглядит афиша?",
        knobs: [
          { id: "twist", kind: "range", label: "Поворот", min: 0, max: 120, step: 1, unit: "°", default: 20 },
          { id: "frame", kind: "toggle", label: "Рамка" },
          { id: "paper", kind: "select", label: "Фон", options: [{ id: "ultramarine", label: "Ультрамарин" }] },
        ],
        presets: [{ name: "Ночь", values }],
        derived: [{ id: "turns", label: "Обороты", formula: "twist / 360" }],
      },
      { id: "where", type: "spot", title: "Где оставим пометку?", images: ["poster.svg"] },
      {
        id: "time", type: "tradeoff", title: "Сколько оставить на проверку?", poles: ["Открыть вовремя", "Проверить оба ряда"],
      },
      versus,
    ],
  }));
  await d.answer(id, "poster", { values, preset: "Ночь", snapshots: [{ name: "A", values }], picked: "A", tuned: true });
  await d.answer(id, "where", { points: [{ x: 10, y: 80, w: 60, h: 10, text: "Поднять дату" }] });
  await d.answer(id, "time", { value: 78 });
  await d.answer(id, "names", { pairs, touched: true });

  await page.goto(d.url(id).replace("/#", "/?lang=ru#"));
  await card(page, "poster").waitFor();
  await page.locator(".bar-done").click();
  const review = page.locator(".rv-a");
  const localized = [
    /Пресет «Ночь».*Поворот 106°.*Рамка Вкл.*Фон «Ультрамарин».*Обороты.*Сохранено: A.*Выбрано: A/,
    /Отметки \(1\).*область.*Поднять дату/,
    /78\/100.*в сторону «Проверить оба ряда»/,
    /Победитель: Первая орбита.*3 пары/,
  ];
  await expect(review).toHaveCount(localized.length);
  for (const [index, answer] of localized.entries()) {
    await expect.soft(review.nth(index)).toHaveText(answer, { timeout: 800 });
  }
  await page.locator("#overlay .btn.primary").click();
  const summary = page.locator(".sum-row .sum-a");
  await expect(summary).toHaveCount(localized.length);
  for (const [index, answer] of localized.entries()) {
    await expect.soft(summary.nth(index)).toHaveText(answer, { timeout: 800 });
  }

  const raw = page.locator(".done-digest");
  await expect(raw).toBeHidden();
  await page.locator(".sum-raw summary").click();
  await expect(raw).toContainText('from "Ночь" · twist 106°, frame on, paper "ultramarine"');
  await expect(raw).toContainText('1 marked: area 10,80 60x10% "Поднять дату"');
  await expect(raw).toContainText("toward Проверить оба ряда");
  await expect(raw).toContainText("winner: Первая орбита");
});
