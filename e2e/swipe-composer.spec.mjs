import { writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { test, expect } from "@playwright/test";
import { startDecide } from "./helpers.mjs";

test.use({
  viewport: { width: 390, height: 810 },
  deviceScaleFactor: 2,
  isMobile: true,
  hasTouch: true,
  locale: "ru-RU",
  serviceWorkers: "block",
});

const composerState = (input) => input.evaluate((field) => {
  const body = field.closest(".sw-card-body");
  const box = field.closest(".sw-own-box");
  const viewport = window.visualViewport;
  const screen = {
    left: viewport.offsetLeft,
    top: viewport.offsetTop,
    right: viewport.offsetLeft + viewport.width,
    bottom: viewport.offsetTop + viewport.height,
  };
  const scroller = body.getBoundingClientRect();
  const locate = (control) => {
    const rect = control.getBoundingClientRect();
    const point = [rect.x + rect.width / 2, rect.y + rect.height / 2];
    const hit = document.elementFromPoint(...point);
    const fullyVisible = [screen, scroller].every(({ top, right, bottom, left }) =>
      rect.top >= top && rect.right <= right && rect.bottom <= bottom && rect.left >= left);
    return { rect: rect.toJSON(), point, hit: hit?.className ?? null, reachable: fullyVisible && control.contains(hit) };
  };
  return {
    focused: document.activeElement === field,
    screen,
    scroller: scroller.toJSON(),
    scrollTop: body.scrollTop,
    composerHeight: box.getBoundingClientRect().height,
    input: locate(field),
    submit: locate(box.querySelector("button")),
  };
});

test("the illustrated Swipe card reveals both own-answer controls on a phone", async ({ page }, testInfo) => {
  const d = await startDecide({ name: "swipe-composer" });
  try {
    await page.route(/^https?:/, (route) => route.request().url().startsWith(`${d.origin}/`) ? route.continue() : route.abort());
    const id = await d.open({
      title: "Список задач",
      goal: "Выбрать вид списка",
      lang: "ru",
      cards: [
        {
          id: "list",
          title: "Как показать задачи?",
          left: { label: "Списком", image: "home-list.svg" },
          right: { label: "Доской", image: "home-board.svg" },
        },
        { id: "details", title: "Где показать заметки?", left: "В списке", right: "В карточке" },
      ],
    }, { mode: "swipe", specDir: fileURLToPath(new URL("../examples/swipe.assets/", import.meta.url)) });
    await page.goto(d.url(id));
    const images = page.locator(".sw-card.front .sw-side img");
    const waitForImages = () => expect.poll(() => images.evaluateAll((elements) =>
      elements.length === 2 && elements.every((image) => image.complete && image.naturalWidth > 0))).toBe(true);
    await waitForImages();

    await page.getByRole("button", { name: "свой ответ", exact: true }).tap();
    const input = page.getByRole("textbox", { name: "свой ответ", exact: true });
    await expect(input).toBeFocused();
    await waitForImages();
    const opened = await composerState(input);
    const answer = "Список, заметки по нажатию.";
    await page.keyboard.insertText(answer);
    await expect(input).toHaveValue(answer);
    const typed = await composerState(input);
    await writeFile(testInfo.outputPath("geometry.json"), JSON.stringify({ opened, typed }, null, 2));
    await page.screenshot({ path: testInfo.outputPath("composer.png") });

    for (const [phase, state] of Object.entries({ opened, typed })) {
      expect(state.composerHeight).toBeLessThan(state.scroller.height);
      expect(state, phase).toMatchObject({ focused: true, input: { reachable: true }, submit: { reachable: true } });
    }

    await page.touchscreen.tap(...typed.submit.point);
    await expect.poll(async () => (await d.round(id)).swipe.answers.list).toMatchObject({ side: "own", text: answer });
  } finally {
    await d.stop();
  }
});
