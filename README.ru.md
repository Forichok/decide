# decide

Локальный MCP-плагин для **Claude Code** и **OpenAI Codex**. Агент показывает
варианты и макеты в браузере. Вы отвечаете свайпами и отправляете
агенту готовый бриф.

[Попробовать демо](https://forichok.github.io/decide/ru/#demo) · [Установка](#установка) · [Когда пригодится](#когда-пригодится) · [English](README.md)

<p>
<a href="https://forichok.github.io/decide/reels/start.html?lang=ru"><picture>
  <source media="(prefers-reduced-motion: no-preference)" type="image/webp" srcset="https://forichok.github.io/decide/media/decide-ru.webp">
  <img src="https://forichok.github.io/decide/media/decide-ru.jpg" width="1200" alt="Один свайп возвращает выбранное меню в чат с Codex. Посмотреть демо decide за 24 секунды.">
</picture></a>
</p>

[Пройти пример с пиццерией](https://forichok.github.io/decide/reels/start.html?lang=ru&demo=1) · Выберите макет меню, поменяйте цвет кнопки и отметьте лишние 200 ₽ в чеке. Скачайте сайт со своими настройками. Демо работает без установки и запросов к модели.

## Установка

Нужен Node.js 20 или новее.

### В чате Claude Code

```text
/plugin install decide --marketplace Forichok/decide
```

В версиях Claude Code до 2.1.275 введите две команды.

```text
/plugin marketplace add Forichok/decide
/plugin install decide@forichok
```

### В терминале для Codex

```bash
codex plugin marketplace add Forichok/decide
codex plugin add decide@forichok
```

### Первый раунд

Начните новую сессию агента и отправьте в чат этот запрос.

```text
Через decide в режиме Swipe задай мне три вопроса о таймере для работы. Покажи по два варианта. Дождись моего брифа, прежде чем писать код.
```

Смахивайте карточки или выбирайте стрелками. Проверьте бриф перед отправкой агенту.

Чтобы посмотреть остальные возможности, запустите `node decide.mjs --demo`
из каталога локальной копии репозитория.

### Автообновление

**Codex Desktop** проверяет Git-каталоги при запуске. Автообновление можно
включить явно. Добавьте [`auto_update = true`](https://github.com/openai/codex/blob/rust-v0.180.0-alpha.5.1/codex-rs/config/src/types.rs#L1362-L1366)
в существующий раздел `[marketplaces.forichok]` файла `~/.codex/config.toml`.
Если во время выпуска Codex был открыт, перезапустите приложение для проверки.

**В Claude Code** один раз откройте `/plugin` → **Marketplaces** →
**forichok** и включите [Auto-update](https://code.claude.com/docs/en/plugins/install#turn-auto-update-on-or-off-for-a-marketplace).
Чтобы применить обновление в текущей сессии, после загрузки выполните `/reload-plugins`.

При установке по инструкции выше клиент следит за веткой `master`. Изменения
могут прийти ещё до публикации релиза на GitHub. Если вы закрепили тег,
версия останется прежней. Когда новая версия запустится, откройте раунд
по прежней ссылке. Сохранённые ответы останутся на месте. Если при ревью
кода снова нужен доступ к полным файлам, попросите агента заново открыть
ревью командой `node decide.mjs open <раунд>`.

## Когда пригодится

- `/decide` в Claude Code или `$decide` в Codex. Выберите вариант, сравните два макета или задайте вопрос прямо под карточкой. [Как проходит раунд](README.md#how)
- `/decide:swipe` в Claude Code. Если задача ещё не ясна, выбирайте стрелками по одному ответу на карточке. Агент по ходу собирает бриф. [Клавиши и примеры](README.md#swipe-interview)
- `/decide:review` в Claude Code. Просмотрите изменения по разделам, оставьте комментарии к строкам и решите, можно ли принять изменения. [Ревью кода](README.md#code-review)
- `/decide:visual` в Claude Code. Сравните скриншоты или видео до и после. Отметьте место на экране или момент в записи, который нужно перепроверить. [Визуальная приёмка](README.md#visual-acceptance)

В Codex можно попросить агента провести интервью, открыть ревью или сравнить
результат обычными словами.

## Где хранятся ответы

Сервер decide слушает только `127.0.0.1`. Раунды, журнал решений и снимки
хранятся в `~/.decide/projects/<project>/`. Переменная `DECIDE_HOME` меняет
каталог хранения. У плагина нет телеметрии.

Ответы получает агент в вашей сессии. В HTML-экспорт раунда входят вопросы
и приложенные материалы.

[Все команды](README.md#commands) · [Настройки](README.md#settings) · [Формат раунда](skills/decide/spec.md) · [Безопасность](README.md#security)
