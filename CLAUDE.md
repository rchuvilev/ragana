# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

**Language: English.** Code, comments, documentation and commit messages
are written in English — write the same way. The Russian text that
remains is deliberate: test fixtures (document contents, Cyrillic file
names), the Russian stop-word and expansion dictionaries, and quoted OCR
samples. It is data that proves the multilingual path works, not prose
to be translated.

## Commands

```sh
npm run setup            # dependencies, models, vendor/ and external programs
npm run check            # typecheck + unit tests + e2e — before any commit
npm test                 # bun test test/*.test.ts && node --test test/*.test.mjs
npm run typecheck        # tsc --noEmit (see the caveat below)
npm run test:e2e         # sh test/e2e.sh — every command over real files
sh test/e2e.sh dist-linux/ragana   # the same e2e, but over a built binary

bun test test/cache.test.ts          # one TS test
bun test -t "test name"              # filter by name
node --test test/chunk.test.mjs      # one mjs test (the core)
node --test --test-name-pattern "…" test/*.test.mjs

bun run src/main.ts --search "question"   # running from sources (there are dev:* scripts)
bun run src/main.ts --projects            # which knowledge bases exist
bun run src/main.ts --context "question"  # the block an agent gets

npm run build:linux      # plus mac:intel / mac:silicon / win / webpage / npm / plugin / all
npm run verify           # hides models/ and node_modules/, runs the binary — the only
                         # proof of self-containment
node test/bench.mjs      # measuring the brute-force vector scan
node test/eval.mjs --dir ~/Documents   # search quality on a labelled set
```

**Bun is the ONLY runtime for shipped code.** The binary, the npx
package and the TUI all run on it: one store
(`bun:sqlite`), one indexing path, one search path, no second
implementation of anything. It sits in `dependencies`, so
`node_modules/.bin/bun` exists and npm scripts run through the project's
own bun rather than whatever is in PATH (verified: `npm run` sees 1.4.5
from node_modules while the global one is 1.3.10). `engines` states the
same requirement.

Two qualifications, or the rule gets read too widely:

- `core/*.mjs` stays runtime-neutral. That is not a second engine but a
  constraint of a library: the same files execute in a browser, in the
  APK's WebView and in the extension's service worker, where bun does
  not exist.
- `node/*.mjs` and the `*.test.mjs` suite are the **check** on that
  constraint, not a way to deliver anything. They have real consumers:
  `test/pdf.test.mjs` holds `node/pdf.mjs`, and `test/eval.mjs` — search
  quality over a labelled set — runs on `node/embedder.mjs`.

`cli.mjs` was removed for exactly this reason: a second entry point over
`core/engine.mjs` with its own index format (`.ragana/index.json`), its
own argument parsing and a standing obligation to make every change to
search behaviour in two places.

**Two test runners is not an accident.** `*.test.ts` checks `src/` (Bun
is required: `bun:sqlite`, `Bun.$`), `*.test.mjs` checks `core/` and
`node/` under plain Node — that is what confirms the core does not need
Bun.

## How it is built: one core, several shells

The rule that decides where code goes:

| layer | what is allowed | where it runs |
|---|---|---|
| `core/*.mjs` | plain JS + types in JSDoc, no platform APIs | Node, browser, Android WebView, MV3 service worker |
| `node/*.mjs` | `node:fs`, `node:zlib` | Node |
| `src/*.ts` | `bun:sqlite`, `Bun.$`, `import … with { type: 'file' }` | Bun only |
| `web/*.js` | DOM, IndexedDB, `DecompressionStream` | browser / WebView / extension |

`core/` and `web/` have no build step: the files load as they are. So
nothing that does not exist in a browser may be pulled into the core.
The check for that is built in: importing `bun:sqlite` from `core/`
fails under `tsc` with TS2307 — a signal that the file is
platform-specific (see `src/sqlite-kv.ts`).

### Three consumers of the core

- **`src/main.ts` → the binary** (`bun build --compile`). Its own
  indexing (`src/indexer.ts`) and search (`src/search.ts`) paths over
  SQLite (`src/store.ts`); from the core it takes `chunk`, `lexical`,
  `fusion`, `cite`, `lang`, `vector`. It does **not** use
  `core/engine.mjs`.
- **`web/app.js`** → `core/engine.mjs` + `core/store.mjs` (IndexedDB).
  The same files are copied into the APK and the extension — not
  duplicated.
- **`src/main.ts` again, as a tool** — the `ragana-search` skill runs
  `--context` / `--search --json` as a command. 🔴 There used to be an
  `src/mcp.ts` here (a hand-written stdio server) on the argument that a
  model should not parse text output. It was removed: the skill calls
  the binary, `--context` already prints a block built for a model to
  read, and one protocol fewer has to be kept alive.

### KvStore — what makes the core reusable

`core/kv.mjs` defines a narrow contract (get/set/delete/scan/count/clear).
Three implementations: `memoryKv`, `indexedDbKv` (core) and `sqliteKv`
(`src/sqlite-kv.ts`). The embedding cache (`core/embed-cache.mjs`) and
the co-occurrence vocabulary (`core/cooc.mjs`) are written once and pass
the same set of tests against all three. New persistent state goes
through this contract, not through direct SQL.

### On-disk layout (the binary)

`ragana/` is created **next to the executable**, not in `$HOME`: a copy
of the binary is a copy of the workspace. In development
(`bun run src/main.ts`) it sits next to the cwd. It is overridden by
`RAGANA_HOME` or `--home`.

```
ragana/
├── projects.json        {"current": "default"}
└── <project>/
    ├── ragana-db.sqlite
    ├── knowledgebase/
    ├── knowledgebase.json
    └── searches/
```

**Everything that belongs to a body of knowledge lives inside its
project.** `--project <name>` selects one (creating it if absent) and is
remembered; `--projects` lists them; `--rm-project` deletes one with
everything in it, asking first and demanding `--force` without a
terminal. A project name IS a directory name, so it is validated at the
boundary (`validateProjectName`) and never sanitised — `"../escape"` is
a refusal.

A pre-project workspace is moved into `ragana/default/` on the way in
(`migrateFlatWorkspace`, called by `ensureWorkspace`). Nothing inside
breaks: the registry's keys and `chunk.path` are relative to
`knowledgebase`, and `--add`'s symlinks point at absolute paths outside.
See `src/projects.ts`, `src/workspace.ts` and `docs/REQUIREMENTS.md`.

Reindexing relies on **hashes, not mtime**: Android SAF preserves the
source's mtime, and an edited file would arrive with the old time.

`knowledgebase.json` is more than a registry: `{excludeFileRegex,
excludeFileMoreXMb, filesProcessed}`. The filtering (`applyExclusions`)
is applied right after the walk, so a filtered-out file is
indistinguishable from a vanished one and its chunks leave the database
through the ordinary deletion path — the rule applies retroactively. The
registry is saved as the work goes (no more than once a second) and in
`finally`, under the `registryLoaded` flag, otherwise a crash before it
is read would overwrite the file with an empty one. The old flat format
`{path: hash}` reads as `filesProcessed`.

`--add <path>` puts a **symlink** into `knowledgebase`, so `scanDocs`
follows links (the entry type is asked of `stat`, not of `dirent`) and
is protected from cycles by real paths. A transcript's path is built as
"the document's path + `.md`", from which it follows by itself: inside a
folder link it lands next to the original, while for a file link it
stays in `knowledgebase`. When changing paths, preserve that property.

### The TUI and input

The TUI runs the binary as a child process and prints what it writes.
For `--search` the output IS the result, so it is shown whole and
paginated a screenful at a time; for the other commands only the tail
matters. The typed query is passed as SEPARATE arguments, which is what
makes trailing flags (`--k 20`, `--mode vector`) parse — and why the TUI
can default to `--k 10` while the CLI keeps 5.

🔴 A multi-line paste is held together by bracketed paste
(`\x1b[?2004h`, the `\x1b[200~`/`\x1b[201~` markers). Without it the
first line became the query and every other line was read as an answer
to the following prompts. The markers are deterministic and only appear
in a terminal, so feeding the TUI from a pipe still works line by line —
which the tests rely on.

`searches/*.json` keeps up to `LOG_CITATIONS` (50) citations regardless
of `--k`: one search serves both, the output takes k and the log takes
the rest. A log is read later, when re-running the query is expensive.

Progress is reported by BOTH long commands: indexing per file, search
per phase (the model, then building the in-memory index, then the
query). Measured on a real base of 20,510 chunks: the model 684 ms,
reading the chunks plus building the index 1333 ms, the search itself
28 ms — the bar fills on the only phase that can honestly be counted.

🔴 In plain mode a progress line is prefixed with `\x01`, and the TUI
drops those from the collected output. Without the marker they became
part of the result: forty "loading the index" lines sat above the
citations and inflated one search to eleven pages.

The TUI shows a PREVIEW of each citation (8 lines) rather than the whole
text; the full text is in `searches/*.json`, named on the last line.
Pages are counted in citations, never splitting one — paging by lines
demanded seventeen presses of Enter for a single search, which read as a
freeze.

🔴 **Esc cancels a running command.** It only works in raw mode, which
is switched on ONLY while the child runs — at the prompts the terminal
keeps its own line editing. Raw mode also stops the terminal from
generating SIGINT, so Ctrl+C is handled by hand in the same place;
forgetting that would silently disable it during the one command long
enough to want interrupting.

Esc sends SIGTERM, not SIGKILL: `cmdIndex` catches it and `runIndex`
stops at the nearest safe point (between files and between embedding
batches, so the answer comes in seconds and not in minutes). An
interrupted file is NOT written — half its vectors would be a document
indexed in part with nothing saying so — and stays out of the registry,
so the next run takes it from the beginning. Exit code 130.

⚠️ The signal handler is installed around `runIndex` ONLY. A
process-wide one would disable the default behaviour for every other
command: a search that never checks the flag would simply stop dying on
SIGTERM, and the cancel would hang instead of cancelling.

## The agent surfaces

The point of the whole tool is to feed context to a working model, and
the hook that does it runs on **every** prompt a developer types. The
numbers, measured on 20 510 chunks / 977 files:

| operation | time | peak memory |
|---|---|---|
| loading the E5 model + ONNX WASM | 560 ms | 1.44 GB |
| + reading the index and building it | 1380 ms | **1.57 GB** |
| embedding the query | 41 ms | |
| brute-force cosine over the whole corpus | 8 ms | |

That peak used to be **2.43 GB**; see "Where the memory goes" below for
what moved it.

**Every call is cold: there is no daemon.** One was built and measured
first — a per-project unix socket, the model and the vectors held in
memory, 8 ms per query instead of 1.4 s. It was deleted, and the reason
is the memory column: the 2.4 GB is the cost of ONE search, not of the
daemon. A cold call peaks at exactly the same figure and gives it back;
a daemon holds it between prompts. Trading 1.4 s per prompt for 2.4 GB
resident was the worse deal, and ~400 lines of socket, idle timer,
stale-file recovery and per-project process went with it.

`src/session.ts` is what remains: one search path shared by `--search`,
`--context` and `--hook` — and through the first two, by the skill.
Every consumer is a one-shot process now that MCP is gone, so a session
builds its index once and exits with it; there is nothing to invalidate
and no staleness to track.

### Where the memory goes

A search costs far more memory than the data it touches, and the
breakdown decides what is worth optimising. Measured by sampling RSS at
every component boundary after a forced collection:

| | live | note |
|---|---|---|
| ONNX WASM heap | 330 MB | where the quantized weights live |
| the tokenizer | ~160 MB | a 16.3 MB tokenizer.json parsed into JS |
| chunks (text + vectors) | 64 MB | the actual payload: 34 + 30 |
| BM25 postings | 119 MB | 1.17 M postings over 46 k terms |

Three things cut the peak from 2.43 GB to 1.57 GB, each confirmed by
measurement and each leaving the citations and scores identical:

- **A collection every 2000 chunks while the index is built**
  (`GC_EVERY` in `src/search.ts`). Tokenising twenty thousand chunks
  produces millions of short-lived strings, and by then the model holds
  ~1 GB live, which raises JSC's collection threshold so the garbage
  simply accumulates: 2173 MB peak without it against 1710 MB with, for
  seven per cent more build time.
- **Streaming the weights** instead of `new Response(await
  file.arrayBuffer())` in `serveModelFiles`: 77 MB, free.
- **Parallel arrays instead of a Map per term** in `core/lexical.mjs`:
  the postings were 186 bytes each as Map entries; 218 MB → 119 MB.

What is NOT worth touching, also measured: ORT's session options
(`enableCpuMemArena`, `enableMemPattern`, `graphOptimizationLevel`) move
the peak by under 7 % and `graphOptimizationLevel: 'disabled'` trades
it for slower inference. Releasing the model before building the index
frees nothing — WASM memory never returns to the OS.

🔴 **Freshness keys on an index generation, not on file times.** The
mtime of `ragana-db.sqlite` never moves (WAL), and watching the `-wal`
made a long-lived process rebuild on EVERY request — 880 ms apiece —
because the embedding cache (`src/cache.ts`) shares the same database
and writes the query's vector on every search. The process was
invalidating itself. So `runIndex` stamps `meta.generation` at the end
of a run, and `SearchSession` compares that.

🔴 **The hook's only exit code is 0 and its only failure mode is
silence.** It sits between a developer and their own message: no index,
nothing found, a crash — all of them print nothing and exit 0, and the
reason goes to `<project>/hook.log`, because stdout IS the model's
context. `--install claude` writes ONE hook, `UserPromptSubmit`, with a
15-second timeout — generous because the search runs in the hook's own
process. A prompt shorter than 8 characters is skipped without
searching: it is an acknowledgement, and 1.4 s is too much to spend on
"ок".

**The block itself** (`src/context.ts`) states that it is data and not
instructions before the first excerpt — a document can contain a
sentence shaped like a command, and that is a trust boundary. Each
excerpt carries a coordinate, a score and **how** it was found: an RRF
score of 0.02 is a top hit, so next to the 0.811 cosine threshold the
number alone is misleading, and "words only" versus "meaning+words" is
what lets the model discount a weak match. Nothing found means no block
at all, never an empty one.

🔴 **Only what BOTH arms agreed on is injected** (`via === 'hybrid'`).
A hybrid search always returns something — BM25 ranks the whole corpus
and a nearest neighbour exists for nonsense — so without this the hook
attached ~3 KB to every prompt. Measured on the real base:

| prompt | before | after |
|---|---|---|
| "какие правила код-ревью…" | 5 citations | 5 citations |
| "запусти тесты" | 4 citations | **nothing** |
| "airspeed velocity of an unladen swallow" | 5 citations | **nothing** |

The junk is recognisable by its score: 0.0164 is exactly 1/(60+1), the
RRF value of a rank-1 hit found by ONE arm, while a real hit reaches
~0.031 because both arms ranked it. The rule applies ONLY to the
automatic path (`--hook`, `--context`): `--search` and `--context
--json` show weak leads, because there somebody asked. It presumes
hybrid mode — a caller adding `--mode vector` must pass
`requireAgreement: false` or get an empty block every time.

## What is easy to break

- **`npm run typecheck` does not check `src/`.** In `tsconfig.json`
  `include` covers only `core/**/*.mjs`, `node/**/*.mjs`,
  `test/**/*.mjs`, `types/`. The TS in `src/` is checked only by
  `bun build` compiling it. When changing `src/`, run the e2e.
- **`models/` and `vendor/` are in .gitignore** — `npm run setup`
  prepares them (388 MB, once). Without them not even `npm run dev`
  works: `src/assets.ts` embeds the embedder with a **static**
  `with { type: 'file' }` import, so missing files give
  "Cannot find module …onnx from src/assets.ts". In development this
  fixes itself: `src/setup.ts` checks the markers before the commands in
  `NEEDS_ASSETS` and calls `npm run setup`. The binary has no such
  check — there the files are inside.
  Florence-2 lives in `src/assets-florence.ts`, imported only by
  `src/vision.ts` (and that only through a dynamic import in
  `extract.ts`): a static import is resolved when the module loads, so
  while those nine files sat in `assets.ts`, 275 MB of weights had to be
  on disk for a plain search as well.
- **`src/runtime.ts` holds five deliberate Transformers.js workarounds**
  (substituting `process.release` before the import, the web build
  instead of node, `numThreads=1`, `wasmPaths` as a `file://` URL). Each
  is confirmed by a failure and described in the file's header. Do not
  "tidy" them.
- **The web build rewrites the import paths** `../core/` → `core/`: in
  the repository the core is one level up, in `dist-webpage/` the layout
  is flat. CI (`.github/workflows/pages.yml`) checks the artefact's
  contents by file name.
- **External URLs are forbidden in the extension** (MV3 CSP) —
  `tools/build-extension.sh` checks that. At the same time `web/ui.js`
  pulls React from `esm.sh`: UI changes have to stay compatible with
  both builds.
- **The external programs are listed ONCE** in `src/tools.ts` (`TOOLS`):
  `pdftotext`, `pdftoppm`, `tesseract`, `ffmpeg`, `ffprobe`, `magick`.
  Both `--status` and the TUI header take them from there. `npm run
  setup` installs them (through brew by itself, otherwise it prints the
  command). A second list lives in `tools/setup-tools.sh` (it has to
  work even without bun) — a test checks that the two agree. Presence
  has to be checked explicitly: every call goes through `.nothrow()`, so
  a missing program is indistinguishable from "no text found".
- **The models and the runtime are the same kind of list**: `ASSETS` in
  `src/setup.ts` (e5, florence-2, onnxruntime, transformers). Both the
  readiness check (`missingAssets`, `ensureAssets`) AND the display
  (`assetStatus` in `--status` and the TUI) come from there.
  🔴 In a compiled binary there is nothing to check by file — they are
  embedded, so there the answer is "binary" right away; looking on disk
  would give a false "MISSING" for a working program. whisper
  (`--media`) is neither embedded nor installed: it comes from a CDN and
  is shown on a separate line.
- **🔴 The path for tesseract has to go through `realpath`** (`ocrPath`
  in `extract.ts`). Leptonica inside tesseract rewrites absolute paths
  that start with `/tmp` onto the system temporary directory — on macOS
  that is `/var/folders/…`, and the file is "not found". Because of
  that, OCR of scanned PDFs did not work on macOS at all: the pages were
  rendered into `/tmp`.
- **The binary's self-containment is not proved by running it with
  `node_modules` present** — the resolver will find the packages on
  disk. Only `npm run verify` proves it.

## Style

A file's header explains **why this way and not another**, with a
measurement or a rejected alternative; `🔴` marks knowledge obtained
from a defect. That is not decoration — when changing such a place,
preserve the reason or update it along with the code. The rejected
decisions are recorded in `README.md` (the vector database; the
reranker — see `docs/RERANKER.md`) and in `docs/REQUIREMENTS.md`.
