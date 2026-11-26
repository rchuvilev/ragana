# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

Комментарии, документация и сообщения коммитов здесь на русском — пишите так же.

## Команды

```sh
npm run check            # typecheck + юнит-тесты + e2e — перед любым коммитом
npm test                 # bun test test/*.test.ts && node --test test/*.test.mjs
npm run typecheck        # tsc --noEmit (см. оговорку ниже)
npm run test:e2e         # sh test/e2e.sh — все команды на настоящих файлах
sh test/e2e.sh dist-linux/ragana   # тот же e2e, но на собранном бинаре

bun test test/cache.test.ts          # один TS-тест
bun test -t "имя теста"              # фильтр по имени
node --test test/chunk.test.mjs      # один mjs-тест (ядро)
node --test --test-name-pattern "…" test/*.test.mjs

bun run src/main.ts --search "вопрос"   # запуск из исходников (есть dev:* скрипты)
node cli.mjs ask --dir ./docs "вопрос"  # вторая точка входа, см. ниже

npm run build:linux      # и mac:intel / mac:silicon / win / webpage / npm / plugin / all
npm run verify           # прячет models/ и node_modules/, гоняет бинарь — единственное
                         # доказательство самодостаточности
node test/bench.mjs      # замер перебора векторов
node test/eval.mjs --dir ~/Документы   # качество поиска на размеченном наборе
```

**Два раннера тестов — это не случайность.** `*.test.ts` проверяют `src/`
(нужен Bun: `bun:sqlite`, `Bun.$`), `*.test.mjs` проверяют `core/` и `node/`
под обычным Node — так подтверждается, что ядро не требует Bun.

## Устройство: одно ядро, несколько оболочек

Правило, определяющее, куда класть код:

| слой | что можно | где исполняется |
|---|---|---|
| `core/*.mjs` | чистый JS + типы в JSDoc, никаких платформенных API | Node, браузер, Android WebView, MV3 service worker |
| `node/*.mjs` | `node:fs`, `node:zlib` | Node |
| `src/*.ts` | `bun:sqlite`, `Bun.$`, `import … with { type: 'file' }` | только Bun |
| `web/*.js` | DOM, IndexedDB, `DecompressionStream` | браузер / WebView / расширение |

Шага сборки у `core/` и `web/` нет: файлы грузятся как есть. Поэтому в ядро
нельзя тянуть ничего, чего нет в браузере. Проверка этого встроена: импорт
`bun:sqlite` из `core/` падает на `tsc` с TS2307 — это сигнал, что файл
платформенный (см. `src/sqlite-kv.ts`).

### Четыре потребителя ядра

- **`src/main.ts` → бинарь** (`bun build --compile`). Свой путь индексации
  (`src/indexer.ts`) и поиска (`src/search.ts`) поверх SQLite (`src/store.ts`),
  из ядра берёт `chunk`, `lexical`, `fusion`, `cite`, `lang`, `vector`.
  `core/engine.mjs` **не** использует.
- **`cli.mjs` → Node CLI** поверх `core/engine.mjs`, индекс — JSON в
  `<dir>/.ragana/index.json`. Отдельная программа со своим разбором аргументов
  (`index --dir X`), не путать с флагами бинаря (`--index`). Правку в поведении
  поиска обычно надо внести в обоих местах.
- **`web/app.js`** → `core/engine.mjs` + `core/store.mjs` (IndexedDB). Те же
  файлы копируются в APK и в расширение — не дублируются.
- **`src/mcp.ts`** → MCP поверх stdio, протокол написан вручную (три метода),
  чтобы не вшивать SDK в бинарь.

### KvStore — то, ради чего ядро переиспользуемо

`core/kv.mjs` задаёт узкий контракт (get/set/delete/scan/count/clear). Три
реализации: `memoryKv`, `indexedDbKv` (ядро) и `sqliteKv` (`src/sqlite-kv.ts`).
Логика кэша эмбеддингов (`core/embed-cache.mjs`) и словаря совстречаемости
(`core/cooc.mjs`) написана один раз и проходит один и тот же набор тестов на
всех трёх. Новое хранимое состояние — через этот контракт, а не через прямой
SQL.

### Раскладка на диске (бинарь)

`ragana/` создаётся **рядом с исполняемым файлом**, не в `$HOME`: копия бинаря
= копия рабочего места. В dev-режиме (`bun run src/main.ts`) — рядом с cwd.
Переопределяется `RAGANA_HOME` или `--home`. Внутри: `ragana-db.sqlite`,
`knowledgebase/`, `knowledgebase.json` (реестр путь→хэш для частичной
индексации), `searches/`. См. `src/workspace.ts` и `docs/REQUIREMENTS.md`.

Переиндексация опирается на **хэши, а не mtime**: Android SAF сохраняет mtime
исходника, и правленый файл приехал бы со старым временем.

`knowledgebase.json` — это не только реестр: `{excludeFileRegex,
excludeFileMoreXMb, filesProcessed}`. Отсев (`applyExclusions`) применяется
сразу после обхода, поэтому отсеянный файл неотличим от исчезнувшего и его
фрагменты уходят из базы штатным путём удаления — правило действует задним
числом. Реестр сохраняется по ходу работы (не чаще раза в секунду) и в
`finally`, под флагом `registryLoaded`, иначе падение до его чтения затёрло бы
файл пустым. Старый плоский формат `{путь: хэш}` читается как `filesProcessed`.

`--add <путь>` кладёт в `knowledgebase` **симлинк**, поэтому `scanDocs` идёт по
ссылкам (тип записи спрашивается у `stat`, а не у `dirent`) и защищён от циклов
по реальным путям. Расшифровка строится как «путь документа + `.md`», откуда
само собой следует: внутри ссылки-папки она ложится рядом с оригиналом, а для
ссылки-файла остаётся в `knowledgebase`. Правя пути, сохраняйте это свойство.

## Что легко сломать

- **`npm run typecheck` не проверяет `src/`.** В `tsconfig.json` `include` —
  только `core/**/*.mjs`, `node/**/*.mjs`, `test/**/*.mjs`, `types/`. TS в
  `src/` проверяется лишь тем, что `bun build` его компилирует. Правя `src/`,
  прогоняйте e2e.
- **`models/` и `vendor/` в .gitignore** — их готовит `npm run setup` (388 МБ,
  один раз). Без них не работает даже `npm run dev`: `src/assets.ts` вшивает
  обе модели **статическим** импортом `with { type: 'file' }`, поэтому
  отсутствие файлов даёт «Cannot find module …onnx from src/assets.ts». Florence-2
  (275 МБ) нужна при этом и тем, кто не пользуется `--ocr florence`. В режиме
  разработки это чинится само: `src/setup.ts` проверяет метки перед командами
  из `NEEDS_ASSETS` и зовёт `npm run setup`. В бинаре проверки нет — там файлы
  внутри.
- **`src/runtime.ts` — пять намеренных обходов Transformers.js** (подмена
  `process.release` до импорта, web-сборка вместо node, `numThreads=1`,
  `wasmPaths` как `file://`-URL). Каждый подтверждён отказом и описан в шапке
  файла. Не «причёсывать».
- **Веб-сборка переписывает пути импортов** `../core/` → `core/`: в репозитории
  ядро уровнем выше, в `dist-webpage/` раскладка плоская. CI
  (`.github/workflows/pages.yml`) проверяет состав артефакта по именам файлов.
- **В расширении запрещены внешние URL** (CSP MV3) — `tools/build-extension.sh`
  это проверяет. При этом `web/ui.js` тянет React с `esm.sh`: правки UI должны
  оставаться совместимыми с обеими сборками.
- **Внешние программы** перечислены ОДНИМ списком в `src/tools.ts` (`TOOLS`):
  `pdftotext`, `pdftoppm`, `tesseract`, `ffmpeg`, `ffprobe`, `magick`. Оттуда их
  берут и `--status`, и шапка TUI. Ставит `npm run setup` (через brew — сам,
  иначе печатает команду). Второй список живёт в `tools/setup-tools.sh` (он
  обязан работать и без bun) — их совпадение проверяется тестом. Наличие важно
  проверять явно: все вызовы идут через `.nothrow()`, поэтому отсутствие
  программы неотличимо от «текста не нашлось».
- **Модели и рантайм — такой же список**: `ASSETS` в `src/setup.ts` (e5,
  florence-2, onnxruntime, transformers). Оттуда берутся И проверка подготовки
  (`missingAssets`, `ensureAssets`), И показ (`assetStatus` в `--status` и TUI).
  🔴 В собранном бинаре проверять по файлам нечего — они вшиты, поэтому там
  сразу «бинарь»; поиск на диске дал бы ложное «НЕТ» при рабочей программе.
  whisper (`--media`) не вшит и не ставится: тянется с CDN, показан отдельной
  строкой.
- **🔴 Путь для tesseract обязан идти через `realpath`** (`ocrPath` в
  `extract.ts`). Leptonica внутри tesseract подменяет абсолютные пути,
  начинающиеся с `/tmp`, на системный временный каталог — на macOS это
  `/var/folders/…`, и файл «не найден». Из-за этого распознавание PDF-сканов
  не работало на macOS вовсе: страницы рендерились в `/tmp`.
- **Самодостаточность бинаря не доказывается запуском при наличии
  `node_modules`** — резолвер найдёт пакеты на диске. Только `npm run verify`.

## Стиль

Шапка файла объясняет **почему так, а не иначе**, с замером или отвергнутой
альтернативой; `🔴` помечает знание, добытое дефектом. Это не украшение — при
правке такого места сохраняйте причину или обновляйте её вместе с кодом.
Отвергнутые решения зафиксированы в `README.md` (векторная БД, реранкер — см.
`docs/RERANKER.md`) и в `docs/REQUIREMENTS.md`.
