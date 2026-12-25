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
npm run setup            # dependencies, models, the vendored runtime, external programs
bun run src/cli/main.ts --setup   # the same without `npm install` — what the TUI's button runs
npm run check            # typecheck + unit tests + e2e — before any commit
npm test                 # bun (src/ and the interface) + node (src/core/)
npm run typecheck        # tsc --noEmit
npm run test:e2e         # sh test/e2e.sh — every command over real files

bun test test/cache.test.ts          # one TS test
bun test -t "test name"              # filter by name
bun test src/tui                     # the interface's components (ink-testing-library)
node --test test/chunk.test.mjs      # one mjs test (the core)

bun run src/cli/main.ts --search "question"   # running from sources (there are dev:* scripts)
bun run src/cli/main.ts ask "question"        # the block an agent is handed
bun run src/cli/main.ts --projects            # which knowledge bases exist

npm pack                 # the package itself — sources, no build step anywhere
npm run release          # check, bump the minor version, tarball into dist/
node test/bench.mjs      # measuring the brute-force vector scan

bun run test/eval.ts            # search quality: the junk half, default knobs
bun run test/eval.ts --sweep    # every knob, against the current project
bun run test/eval.ts --template > q.json   # a starter question file
bun run test/eval.ts --questions q.json --sweep
```

🔴 **`tools/eval.ts` MEASURES THE SHIPPING PATH** — the same
`Searcher`, the same `createCachedEmbedder`, the same SQLite file. The
harness it replaces (`test/eval.mjs`) scored `core/engine.mjs`, an
engine the program had stopped using, so its numbers described
software nobody ran; it was deleted for that and this must not repeat
it. The one deliberate difference is that it does NOT go through
`SearchSession`, which widens every search to 50 citations and writes
a log file per query — several hundred of them over a sweep.

It has two halves because tuning retrieval is a trade and one number
hides it. **Recall** needs a question file: only the owner of the
documents knows which file answers what, and `--template` saves the
typing of the paths. **Precision** needs no labelling — nonsense and
plain instructions must come back with nothing an agent would be
shown — so it runs against any base today. Precision is the half that
matters most here: the hook attaches excerpts to EVERY prompt, so
answering "run the tests" with five citations is worse than missing
an answer. It applies `MIN_PROMPT_CHARS` for the same reason, or it
would count a leak on "ок" that the hook never searches.

🔴 **MEASURED ON 25 513 CHUNKS, AND TWO OF THEM CHANGED THE CODE.**

| knob | finding |
|---|---|
| `perFile` | **1 now, was unlimited.** The ranking is per CHUNK and the reader wants documents: "Render tests (e2e)" filled five slots with four files and "render test engine plan" with three. Capping gives the slot to the next DOCUMENT — and the ticket's own `index.md`, which somebody had gone looking for, appeared for the first time |
| `vectorWeight` | **THE KNOB IS GONE, and the measurement is why.** "Make meaning dominant" was tried: at 1.5 the answers to both queries above lose the ticket and gain a PNG, a `ci-check.py` and a `test_review_orchestrator.py`. BM25 is what ties a query to the document NAMED that; the embedder generalises to "things about testing". Junk leakage did not move (2/4 at every weight) and it saturates above 1.5, so nothing was bought at any setting — the parameter, and `rrf`'s `weights` under it, were deleted rather than left as a knob nobody should turn. The reason lives on at the `rrf` call in `src/cli/search.ts` |
| `expand` | does nothing on an English corpus — the dictionary is Russian insurance and HR terms. On/off is byte-identical here |
| `minScore` | **RAISING IT TURNS THE MEANING ARM OFF, and that is the whole finding.** Measured again on 25 700 chunks WITH twelve labelled questions: 0.75 / 0.78 / 0.811 / 0.84 / 0.85 are byte-identical (the floor does not bite), 0.86–0.89 drop one of the two leaks, 0.90 drops both, and at 0.92 the hybrid row equals the LEXICAL-ONLY row exactly — same R@1, same MRR, same zero leaks. The threshold is not tuning the trade, it is deleting one arm of it. **The default stays 0.811**, which is the midpoint of a gap measured on another corpus (meaningful from 0.825, nonsense to 0.796 — see `src/cli/search.ts`); 0.870 is above that corpus's meaningful MINIMUM, so it is a per-base setting (`--min-score`) and not a new default |

🔴 **WHO WROTE THE QUESTIONS IS PART OF THE MEASUREMENT.** The twelve
above were written by reading the documents, so they carry the
documents' own words — `openMacro`, `maven-shade-plugin`,
`thresholds.ts` — and BM25 answers those by construction. It shows:
the lexical-only row beats hybrid on them (R@1 92% against 75%,
MRR 0.938 against 0.833). That is a fact about the LABELS, not about
the corpus, and it is why the recall half cannot price the vector arm
until the questions are written from MEMORY, by whoever owns the
documents. A labelled set is evidence only as far as its labels are
independent of the index.

⚠️ **The junk half leaks 2 of 9 on this base** — "run the tests" and
"запусти тесты" both reach a document BOTH arms agree on. CLAUDE.md
used to claim the agreement rule left nothing on those; it did, on
20 510 chunks. It does not on 25 513. The rule is still what makes
the difference (vector-only and lexical-only leak 0 because agreement
is impossible), but it is not the guarantee it was written up as.

🔴 **`capPerFile` RUNS AFTER `mergeAdjacent`, NOT BEFORE.** Link wide,
merge, cap, cut. Capping first would mean a cap of one leaves nothing
adjacent to merge and the +32 % longer quote is gone; linking `k` and
then capping would answer with fewer citations than were asked for.

**Bun is the ONLY runtime for shipped code.** The npx package and the
interface both run on it: one store (`bun:sqlite`), one indexing path,
one search path, no second implementation of anything. It sits in
`dependencies`, so `node_modules/.bin/bun` exists and npm scripts run
through the project's own bun rather than whatever is in PATH
(verified: `npm run` sees 1.4.5 from node_modules while the global one
is 1.3.10). That IS the requirement — there is no `engines` field,
because npm does not know a `bun` engine and would ignore it, while the
dependency cannot be ignored. 🔴 `bun.lock` was deleted for the same
reason: a second lockfile nothing installs from, left over from before,
which still listed `onnxruntime-node` — so one `bun install` would have
quietly restored the 333 MB that had just been removed.

One qualification, or the rule gets read too widely: `src/core/*.mjs`
stays runtime-neutral — plain JS, platform-free, no bun. Not a second
engine; a library constraint kept deliberately, so the core can be
lifted anywhere without being untangled from bun first.

🔴 **THE TESTS THAT NEED A REAL FILE FETCH ONE** (`test/fixtures.ts`,
kept in `test/assets/`, which is COMMITTED — 496 KB buys a suite that
needs no network, and the fetch only repairs a deletion; the word
here used to say "gitignored", which it never was). They used to name paths on one machine
and open with `if (!(await Bun.file(path).exists())) return;` — and
neither path existed any more, so the two checks covering the whole
multimodal half of the requirements, a PDF's page coordinates and OCR
of an image, had been passing without asserting anything. A test that
silently covers nothing is worse than a missing one: it is counted.
The samples come from the projects whose tools we use — pdf.js's
`basicapi.pdf` (3 pages with a text layer), tesseract's own
`phototest.tif`, whisper.cpp's `jfk.wav` — 496 KB in total, fetched
once, beside the tests rather than in `temp/` because they belong to
the suite and not to a workspace. ⚠️ A FAILED DOWNLOAD IS A FAILED TEST on purpose: a fallback to
"skip quietly" would restore exactly the hole this replaced.
🔴 **ONE MORE OF THEM WAS STILL OPEN**: "media without consent" in
`test/extract.test.ts` named `/tmp/speech.wav` and returned when it
was absent, which it always was — the one test of the refusal path
had been asserting nothing while the others around it were repaired.
It takes the fixture now.

🔴 **`test/search.test.ts` IS THE CHAIN, AND IT WAS MISSING.**
`extract.test.ts` proves the three non-text formats become text under
a coordinate; `indexer.test.ts` proves indexing survives a crashing
file — with a stub embedder of four dimensions, which can rank
nothing. Between the two sat the question the program exists to
answer: can what was SAID in a recording be FOUND, and does the
citation say where to listen. It builds its own corpus (three
documents, the PDF, the scan, the recording), indexes it through
`runIndex` with the real embedder and searches it with the real
`Searcher`, so it is the shipping path end to end — and it carries
the quality half that `test/eval.ts` cannot: the answering document
first and `via: 'hybrid'`, junk giving the hook nothing, and
`perFile` capping one document to one slot. ⚠️ The cap is probed with
`merge: false` on BOTH sides, or there is nothing to cap: adjacent
chunks are merged BEFORE the cap, so the cap is handed one long
citation instead of several. ~5 s, and OCR and whisper really run.

⚠️ **THREE THINGS ARE TESTED THROUGH A CHILD PROCESS**, and each for
the same reason — the thing under test decides something once, at
load, or belongs to another program. `test/store.test.ts` holds a
SQLite lock from a separate process (bun:sqlite is synchronous, so an
in-process transaction deadlocks the test instead of exercising the
wait); `test/progress.test.ts` chooses between the marked and the
terminal output from the environment AT MODULE LOAD, so a second
import in the same run would get the mode already chosen; and
`test/pack.test.ts` asks `npm pack --dry-run --json` what the tarball
would hold, because the file list is npm's answer and not ours.

**Two test runs, and neither is an accident.** Under bun: `test/*.test.ts`
checks `src/` (`bun:sqlite`, `Bun.$`) and `src/tui/**/*.spec.tsx` checks
the interface's components. Under PLAIN NODE: `test/*.test.mjs` checks
`src/core/` — and that run is what confirms the core does not need bun,
so it must never be "modernised" onto bun. `npm test` runs both, in that
order.

`cli.mjs` was removed long ago for exactly this reason: a second entry
point over the core with its own index format (`.ragana/index.json`),
its own argument parsing and a standing obligation to make every change
to search behaviour in two places.

## How it is built: one core, one shell

```
src/cli/             the program — every command, the hook, the npx launcher
src/tui/             the interface: React on ink
  components/        atomX/, blockX/, screenX/
  bridge.ts          spawns the CLI with Bun.spawn
src/app/             the state the interface runs on
src/core/            platform-free JS — chunking, BM25, RRF, citations
src/agentic/  what --install writes into Claude Code
src/assets/          the icons
src/docs/            the requirements and the rejected reranker
test/  tools/  temp/
```

🔴 **ONE SHELL, and the second one is why this is written down.** There
used to be a Neutralino window under `src/gui/`: React over a WebView,
~40 MB of platform binaries, its own bridge, its own 27 component
tests — rendering the SAME state through a second set of components.
Every screen had to be changed twice or the two would answer
differently. It is deleted. What it proved is kept: the state still
lives apart from the renderer (`src/app/`), which is what makes the
component tests cheap and what would make a third renderer cheap too.

The rule that decides where code goes:

| layer | what is allowed | where it runs |
|---|---|---|
| `src/core/*.mjs` | plain JS + types in JSDoc, no platform APIs | anywhere |
| `src/app/**/*.ts` | React context and hooks, TS — no renderer, no spawn | with any renderer |
| `src/cli/*.ts` | `bun:sqlite`, `Bun.$`, `Bun.file` | Bun only |
| `src/tui/**/*.tsx` | React, ink, `Bun.spawn` | the terminal |

**Nothing has a build step any more.** The one that existed bundled the
window's TSX for a browser; with the window gone, every file ships as
it is and `npm pack` copies sources. `npm run release` is therefore not
a build: it runs the gates, bumps the MINOR version without a git tag,
and leaves the tarball `npm pack` produces in `dist/` (gitignored). It
does not publish — that is a separate, deliberate `npm publish
dist/<tarball>`. `core/` keeps its platform-free
rule, and the `*.test.mjs` suite under plain Node is what guards it.

### Consumers of the core

- **`src/cli/main.ts` → the program.** Its own indexing (`src/cli/indexer.ts`)
  and search (`src/cli/search.ts`) paths over SQLite (`src/cli/store.ts`); from
  the core it takes `chunk`, `lexical`, `fusion`, `cite`, `lang`,
  `vector` — and that is the whole of `src/core/` now.
- **`src/tui/` → the interface.** It consumes nothing from `src/core/`:
  it spawns the CLI with `--json`. 🔴 That is the rule — the interface,
  the skill and the prompt hook all go through the command, so none of
  them can drift from it.
  ⚠️ **ONE import crosses into `src/cli/`, and it is not an exception
  to that rule**: `src/tui/paths.ts` takes `expandHome` from
  `projects.ts` to list the folder under the "Add symlink" field. The
  rule is about what a command DECIDES; this is the command's own
  answer to what a typed path MEANS, and a second copy of it is
  exactly how the field would come to show one folder while `--add`
  linked another. Everything that DOES something still goes through
  the command.
- **`src/cli/main.ts` again, as a tool** — the `ragana-search` skill runs
  `ask` / `find` as a command. 🔴 There used to be an `src/cli/mcp.ts`
  here (a hand-written stdio server) on the argument that a model should
  not parse text output. It was removed: the skill runs the command,
  `ask` already prints a block built for a model to read, and one
  protocol fewer has to be kept alive.

🔴 **What was deleted from the core, and the shape of the mistake.**
`engine.mjs` (a second search engine), `store.mjs`, `snapshot.mjs`,
`snapshots-db.mjs`, `formats.mjs`, `kv.mjs` with its KvStore contract,
`embed-cache.mjs`, `cooc.mjs` and the whole of `node/` had exactly ONE
kind of consumer left: their own tests. They were written for shells
that no longer exist (a browser page, a Chrome extension), the CLI has
its own SQLite implementation of each, and `test/eval.mjs` measured the
quality of the engine that does NOT ship. A module kept alive by its
own test suite reads as covered code and is dead code; `git log` has it
if a browser shell ever comes back.

### On-disk layout

**Everything lives in `~/.ragana`, one store per machine.**

```
~/.ragana/
├── models/  vendor/     what --setup fetches, ~520 MB
└── projects/
    ├── projects.json    {"current": "…", "settings": {"<project>": {…}}}
    └── <project>/
        ├── ragana-db.sqlite
        ├── knowledgebase/
        ├── knowledgebase.json
        └── searches/
```

🔴 **IT USED TO BE `temp/projects/` NEXT TO WHERE THE PROGRAM IS RUN**,
on the argument that a copy of the directory is a copy of the
workspace. npx made that expensive and then dangerous. **Expensive:**
its cache key is the package SPECIFIER, so `ragana@1.0.3` is a new
directory and the 520 MB of models were fetched again on every
upgrade — and `ragana` and `ragana@1.0.2` are two specifiers, so two
of this machine's three cache entries came from the same session's own
checks. **Dangerous:** a base that follows the cwd is a base that can
land on somebody's files, which is the checkout the legacy migration
renamed five times in one day. A fixed path in `$HOME` has neither
property.

🔴 **`storeDir()` IS NOT MOVED BY `RAGANA_HOME`, and `baseDir()` IS.**
The models belong to the MACHINE, the projects to a person's choice of
workspace: a store that followed the variable would fetch 520 MB again
for every isolated base — the bill this layout exists to stop paying —
and would make `--home /tmp/scratch`, which is what the e2e does, look
like an unprepared machine. `RAGANA_STORE` moves the store itself, for
a small `$HOME` and for the one test that can exercise the cwd
migration.

🔴 **Both names live in `src/cli/projects.ts` and nowhere else**
(`projectsDir`, `storeDir`). `workspace.ts` used to join
`base + 'ragana'` itself, so a rename had to be made in two files or
one of them would quietly read an empty workspace. `storeDir` sits
there rather than beside `baseDir` for a dull reason: `workspace.ts`
imports `projects.ts`, so the other direction would be a cycle.

**Everything that belongs to a body of knowledge lives inside its
project.** `--project <name>` selects one (creating it if absent) and is
remembered; `--projects` lists them; `--rm-project` deletes one with
everything in it, asking first and demanding `--force` without a
terminal. A project name IS a directory name, so it is validated at the
boundary (`validateProjectName`) and never sanitised — `"../escape"` is
a refusal.

Two migrations run on the way in, oldest first, both from
`migrateWorkspace`: `migrateLegacyWorkspace` moves an older workspace
to `~/.ragana/projects/`, then `migrateFlatWorkspace` moves a
pre-project one into its `default/`. The older layouts are
`<base>/temp/projects` (1.0.x) and `<base>/ragana` (before it), each
looked for under the base and — **for the default base only** — under
the cwd, because that is what the base used to be.

🔴 **THE CWD IS SCANNED ONLY FOR `~/.ragana`, and the test suite is
why.** Every test that builds a workspace hands a migration a fresh
temp directory while the cwd is a CHECKOUT, which on a developer's
machine still has `temp/projects` in it — scanned unconditionally, one
`npm test` would rename their real workspace into `/tmp` and the
teardown would delete it. An explicit base means an explicit answer
about where to look.

🔴 **THEY RUN BEFORE THE PROJECT IS RESOLVED, and they did not.**
`resolveProject` reads `projects.json`, which on the run that moves a
workspace in is still sitting at the OLD path — so the first command
after an upgrade resolved to `default`, CREATED it, and answered from
an empty project while the real base was moved in next to it, unread.
Observed on a base of 1324 files. `main.ts` calls `migrateWorkspace`
before resolving; `ensureWorkspace` calls it too, for everyone who
goes straight there. The e2e asserts the absence of that spurious
`default/`.

🔴 **THE LEGACY ONE IS GUARDED BY WHAT IS INSIDE, because a name is not
evidence and it ate a git checkout.** `npx ragana` in a folder holding
a directory called `ragana` — which is where anyone working ON the
program runs it from — renamed that directory to `temp/projects`. The
repository then WAS the projects directory: `src` and `node_modules`
appeared in the interface as projects with 0 files, and the TUI, which
spawns the CLI for every refresh, repeated the move on each one and
buried the checkout a level deeper each time. Nothing was deleted —
`rename`, not `rm` — which is the only reason it was recoverable, five
times over. `looksLikeWorkspace` now requires a marker: one of
`FLAT_ENTRIES` at the top, `projects.json`, or a subdirectory holding
one of them, which is the two shapes `ragana/` ever had. Nothing inside breaks — the registry's keys
and `chunk.path` are relative to `knowledgebase`, and `--add`'s
symlinks point at absolute paths outside — so each is a rename, not a
rewrite of the index. 🔴 Without them an upgrade reads as "nothing is
indexed", which on a real base costs tens of minutes to rebuild. An
existing destination is never overwritten: that state means an
interrupted migration. See `src/cli/projects.ts`, `src/cli/workspace.ts`
and `src/docs/REQUIREMENTS.md`.

Reindexing relies on **hashes, not mtime**: a copy can preserve the
source's mtime, and an edited file would then arrive with the old time.

`knowledgebase.json` is more than a registry: `{excludeFileRegex,
excludeFileMoreXMb, filesProcessed}`. The filtering (`applyExclusions`)
is applied right after the walk, so a filtered-out file is
indistinguishable from a vanished one and its chunks leave the database
through the ordinary deletion path — the rule applies retroactively. The
registry is saved as the work goes (no more than once a second) and in
`finally`, under the `registryLoaded` flag, otherwise a crash before it
is read would overwrite the file with an empty one. The old flat format
`{path: hash}` reads as `filesProcessed`.

🔴 **THE REGISTRY IS NOT THE INDEX, AND WHERE THEY DISAGREE IT IS THE
REGISTRY THAT LIES.** They are two files and only one of them can go
missing — a workspace copied without the sqlite, a database deleted,
and `store.clear()` on a model change, which empties the database
while `knowledgebase.json` still lists every document in it. Believed,
it deadlocks the program against itself: `--index` answers "everything
is up to date: 1333 files" and `--search` answers "the index is empty
— run --index first", so the user is sent to the one command that
refuses to do anything. **Observed on a base of 1333 files; four
commands reproduce it.** `runIndex` therefore reconciles before it
diffs — one `SELECT * FROM files`, and whatever the database has
forgotten is new work again, with a warning saying so.
⚠️ **WHICH MAKES THE `files` TABLE THE RECORD OF WHAT WAS PROCESSED,
not of what has chunks.** A file that yields nothing — a video with
`media: skip`, a scan with no text — is written there with
`chunks: 0`, exactly as a document whose chunks were all too short
already was. Without that row the reconciliation reads it as lost and
hands it back to ffmpeg on **every** run. Found by an independent
review pass, and it is why the empty-extraction branch writes to both
places.

🔴 **ONE FILE IS SKIPPED WITHOUT ANY RULE: OUR OWN.** `ensureWorkspace`
writes a `README.md` into `knowledgebase/` telling the user what to put
there, and indexing it makes the program quote its own instructions
back at a model — in a project that held nothing else it WAS the answer
to every question. `isOwnReadme` recognises it BY CONTENT, so the
moment somebody writes a real README there it is a document like any
other; the text lives in one place (`DOCS_README`) because the writer
and the comparison must not drift apart. It is dropped BEFORE the
skipped counter, because that counter is about the user's documents
and a yellow line naming a file the program wrote itself would appear
on every run forever; a copy already in the database leaves it on the
next `--index`, the same way a file that vanished does.

🔴 **The JSON that must not tear goes through `writeAtomic`**
(`src/cli/atomic.ts`): write to a SIBLING `.tmp`, then `rename`. `writeFile`
truncates before it writes, and the registry is rewritten once a second
through a run that can last hours — a crash in that window leaves a
torn file, which reads as "nothing indexed" and costs those hours
again. Three callers and no more: `knowledgebase.json`, `projects.json`
(a torn one silently moves every later command to the default project)
and the user's `~/.claude/settings.json` (someone else's file, holding
hooks we did not put there, and nothing can regenerate it). The search
logs, the transcripts and `SKILL.md` stay on a plain write: re-running
the command rebuilds them. The temporary name carries the PID because
two processes can be indexing the same workspace — the interface spawns
the CLI, and a second terminal can run it directly. **No fsync** — the
durable store is SQLite with its own WAL, and this is a cache of a
rebuildable index.

🔴 **Every `new Database` sets `PRAGMA busy_timeout`.** bun:sqlite
leaves it at 0, so a second writer is refused on the spot with
`SQLITE_BUSY` rather than queued — and there are regularly two on
`ragana-db.sqlite`, because the embedding cache (`src/cli/cache.ts`) stores
the query's vector on EVERY search while an indexing run holds a write
transaction. The hook's only failure mode is silence, so the collision
would have surfaced as context no longer being injected, with nothing
saying why. The test holds the lock from a SEPARATE PROCESS
(`test/store.test.ts`): bun:sqlite is synchronous, so a transaction held
in-process deadlocks the test instead of exercising the wait.

`--searches` lists what this project has been asked, newest first,
and `--searches <file>` reads one back in full. 🔴 The interface's
Results screen is a renderer of that JSON and never reads the
directory itself — the same rule that keeps every other screen from
growing a second idea of what a command does.

🔴 **A HISTORY THAT CANNOT BE READ IS NOT AN EMPTY ONE**, and it was
written as one at both ends. `listSearches` caught every error from
`readdir` and returned `[]`; the interface then wrote
`searches.data ?? []`, which turns a command that FAILED into the
same thing. The screen said "this project has not been searched yet"
— four causes, one sentence, and only the last of them true. Now only
`ENOENT` is an empty history, anything else throws; `readSearch`
returns `null` only for a name that is not ours or a file that is
gone, and throws for one that is there and broken, because the
caller's answer to `null` is "no such search". The interface keeps
the list it has and puts the reason in the scrollback. ⚠️ ONE
unreadable log inside a readable directory is still skipped — that
costs one row of fifty, and opening it says why.

`--rm-link <name>` takes one back out. 🔴 **Only a symlink** (`lstat`
decides): the names inside `knowledgebase` are a mix of links and real
documents somebody dropped there, and unlinking the wrong kind would
delete an original no index can bring back. The chunks stay until the
next `--index`, where a link that is gone reads as a file that
vanished.

`--rename-project <new>` renames the ACTIVE project, and the choice in
`projects.json` follows it — a rename that left `current` pointing at
the old name would create an empty project under it on the next
command, which reads as the rename having lost everything.

`--add <path>` puts a **symlink** into `knowledgebase`, so `scanDocs`
follows links (the entry type is asked of `stat`, not of `dirent`) and
is protected from cycles by real paths. A transcript's path is built as
"the document's path + `.md`", from which it follows by itself: inside a
folder link it lands next to the original, while for a file link it
stays in `knowledgebase`. When changing paths, preserve that property.

🔴 **A LEADING `~` IS EXPANDED BY THE PROGRAM** (`expandHome` /
`absolute` in `projects.ts`), and that is not a convenience. A shell
expands `~/docs` before the command ever sees it — but the interface's
field is not a shell, so `~/.claude` typed into it arrived literally,
became `<the child's cwd>/~/.claude` under `resolve()`, and the
command answered "no such path" into a scrollback nobody was watching:
**two links their owner believed were added.** The same call makes
`--home` and `RAGANA_STORE` absolute, because `scopeToHome` hands them
to CHILD processes that are free to have another working directory.
⚠️ The price is that a file literally NAMED `~` cannot be reached by
that name; `./~` still gets there, and no shell can pass the other one
either.

**The field lists the folder as it is typed, and Tab completes it**
(`src/tui/paths.ts`, `PATH_ROWS`). 🔴 The rows cost no frame height —
they fill what `MENU_BLOCK_ROWS` already reserves, and one more would
make this the one level taller than the others. Two defects a probe
found there, both now tests: a stat that threw (ELOOP, EACCES) took
the WHOLE listing with it, because it runs inside the try that guards
the readdir; and Tab on a prefix matching nothing filled in the bare
directory, deleting the word being typed.

### The interface (`ragana`, with no flags — or `--gui`)

React on **ink**, in `src/tui/`. It replaced @opentui/react, which in
turn had replaced 589 lines of hand-written terminal handling; what let
both replacements be cheap is that the state was already extracted into
`src/app/`.

Why ink and not opentui: both are React on a terminal, but
`@opentui/core` dragged typescript (23 MB) and react-devtools-core
(16 MB) into the package for an interface that draws text, and the one
feature it was chosen for — `<scrollbox>` — is replaced by `<Static>`.

**A header, one level of the menu, and the status as a footer.**

```
🧙‍♀️  RAGana › Project "work" › Active project
──────────────────────────────────────────────────────────────────────────
› 🎯 Active project  📋 Project actions  📁 Content  🗃️ (Re)Index  🔎 Search!  ✅ Results  🤖 Agents  ⚙️ Settings
──────────────────────────────────────────────────────────────────────────

› default (current)
  work  3 files

←→ menu · ↑↓ item · Enter run · Esc back · Ctrl+S search · Ctrl+R index · Ctrl+C exit
every command works in the project chosen here; the CLI remembers it
```

🔴 **THREE COLOURS, AND EACH ONE MEANS ONE THING.** `accent` (violet)
is the CURSOR and nothing else. `brand` (orange, italic) is the
program talking ABOUT the thing under the cursor rather than offering
it — the path in the header, and the two lines that frame the menu.
🔴 WHICH OF THE TWO IS WHERE IS NOT ARBITRARY: what is TRUE right now
(the project, its counts, the programs, the progress) is the line
above the bar, where the eye lands after the name; what the thing
under the cursor WOULD DO is the last line, next to the keys that do
it. Both sit outside the branch that draws the menu, so a running
command and the options panel keep them. Everything in between — the bar,
the list, the help, the name of a project — is the common colour,
because a screen where every row had a shade of its own was a screen
with no cursor. `warn` and `ok` stay what they are.

🔴 **EVERY LEVEL IS `MENU_BLOCK_ROWS` TALL** — the two rules, the bar,
a blank line either side of the list, and the list. Level 1 is given
the same floor and so is the status while a command runs, because
three different heights in one place make the help line and the
footer step up and down as the cursor walks. On a frame that is
repainted whole, that is not just ugly: it IS the repaint.

🔴 **THE STATUS IS THE LAST LINE, AND IN ITALICS.** It is the only
line nothing acts on — no key moves it, no Enter reaches it — so it
sits under everything that does. Above the menu it read as the menu's
first row. The blank line that used to separate it from the header
went with it: a line of the frame is paid for on every keystroke, and
that one was decoration.

🔴 **`accent` IS A COLOUR OUT OF THE LOGO** — `#cc50ff`, the brightest
violet in the grid (hue 283, 66% luminance). The rest of the violets
up there are the picture's background at 11% and unreadable as text.
Taken, not matched: the cursor is the same colour as the thing the
program opens with.

🔴 **THREE THINGS WERE PARKED AND ARE NOW DELETED** — `git log` has
them, and that is the only place they should live. The PICTURE
(`blockLogo/`, 190 lines and 8847 bytes of hex), the TAGLINE and the
PRIVACY line under the name, and the STATUS LINE (`blockStatusLine/`).
A component with no render site reads as covered code — it had its own
spec — and is dead code; kept "one line away from coming back" it is
a second screen nobody is maintaining. What went with the picture:
`MIN_ROWS`, `MIN_COLS`, `extraRows`, `DEFAULT_ROWS`, `LOGO_COLS` and
the "does the frame still fit" tests, none of which had a subject
while the frame is 7 lines. The project did NOT go with the status
line: the path in the header carries it, which is why it is read from
the state there.

🔴 **THE BAR NEEDS 153 CELLS AND A TERMINAL USUALLY HAS 80.** Ten
entries, each a two-cell glyph plus its label, with a two-cell marker
and one cell of gap. ⚠️ Past 80 columns the tail is unreachable by eye
and only ←→ gets there: the next entry should REPLACE a label rather
than extend the line, and `blockMenuBar.spec.tsx` carries the number
so that adding one without noticing is a failing test. Measured with `Bun.stringWidth`, not counted —
two of the glyphs (⚙️ 🗃️) carry a variation selector and terminals
disagree about them. Below 106 the tail is CUT and never wrapped
(`wrap="truncate"`), which is the graceful end of it: a wrapped bar
would be a second row of a frame that is written again on every
keystroke. Verified from the raw pty stream at 130 columns (all seven,
one line) and at 80 (the last entry gone, still one line).
⚠️ Verified from the STREAM and not from a VT replay: a naive replay
of cursor moves miscounts ZWJ and variation-selector emoji by a cell
and reported `🤖 Agent`, which read as a rendering defect and is not
one. When a glyph is involved, grep the bytes.

🔴 **CHOOSING A COMMAND IS ONE LEVEL WITH TWO CURSORS.** The bar and
the chosen entry's items are on screen together and each has its own
axis — ←→ move along the bar, ↑↓ down the list — so no key switches
between them and nothing has to remember which has "focus". That is
why `Nav.col` has two values and not three: there is one boundary
left, and Enter is what crosses it. What the command ACTS ON replaces
both, because a project list and a menu on screen together would be
two things answering ↑↓.

🔴 **THE MENU LIST IS A FIXED HEIGHT** (`MENU_ROWS`, derived as the
longest entry's item count). A box that shrank to fit moved the help
line — and everything under it — by two rows on every ←. A frame that
jumps as the cursor walks reads as a redraw bug, and on a slow
terminal it IS one: ink rewrites the rows that changed, and every row
below a height change has changed. A solo entry draws nothing and
still reserves the rows.

🔴 **THE HEADER'S FIRST LINE IS THEREFORE THE PATH** (`pathOf`), not
the hint. Nothing else is left to say whose list is on screen: three
project names, alone, do not name the thing that produced them. The
hint moved down to sit directly above the list it describes — both on
the first line would be one line nobody can read at 80 columns.

⚠️ The marker is two cells on every bar entry, present or not
(`blockMenuBar.consts.ts`): one that grew a `›` on arrival would shift
every entry after it and the bar would shuffle under the eye reading
it.

🔴 **AN ENTRY WITH ONE ITEM HAS NO LIST, AND A `run` NEEDS NO SCREEN.**
Both are DERIVED from the menu table, never declared — `solo` in
`screenMain.logic.ts` is `items.length === 1`, so an entry that grows
a second item becomes a list by itself. Together they are why the
three commands people reach for most take one key:

| entry | what the bar shows, and what Enter does |
|---|---|
| `Active project` | the PROJECTS are the list under the bar; Enter switches to one |
| `(Re)Index` | no list; Enter starts indexing — there is no "Enter runs it" screen |
| `Search!` | no list; Enter asks for the question |

🔴 **`Results` READS THE PROJECT'S HISTORY, NOT THE SESSION'S.**
`<project>/searches/` is written by every surface SOMEBODY ASKED FOR —
the CLI, the interface, the skill — and outlives the process, which is
exactly when somebody asks what they searched for. 🔴 The hook is the
one that does NOT write there: it searches on every prompt a developer
types, so its logs filled the directory, and this screen, with their
chat messages (208 of them in a real project) where the searches they
had actually made used to be. `SessionSearchOptions.log`. A list built from what this run
remembers would be empty on the first screen after a restart.
🔴 It gets there through a COMMAND, like everything else the screen
shows: `ragana --searches [--json]` for the list and `--searches
<file> --json` for one of them. The interface reading that directory
itself is the line that would make it a second implementation.
⚠️ The file name is the key the interface hands back, so the pattern
that lists them (`SEARCH_FILE`, the same one `pruneSearches` uses) is
also the guard on a path join: `../../projects.json` and
`/etc/passwd` are refused, and `test/workspace.test.ts` says so.
⚠️ `at` comes out of the NAME and not from `stat` — the name is why
the format sorts chronologically, and a copied workspace brings its
own mtimes.

🔴 **A LIST THAT COMES FROM DATA IS WINDOWED TO THREE ROWS.** The
menu's own lists are three at most, but the saved searches are fifty
and a project's links are however many there are: drawn whole they
make the frame taller than the terminal, and ink stops diffing a
frame it cannot address — it clears the screen and paints all of it
on every arrow key, which is the lag this interface was reported for.
`visible` on `BlockMenuColumn`, `MENU_ROWS` where it is passed.
🔴 **EVERY LIST, AND THE FLAG INDEX WAS THE EXCEPTION.** It took
whatever the terminal had left (`paneRows`, now deleted with
`FRAME_CHROME` and `DEFAULT_ROWS`), on the argument that a REFERENCE is
read rather than walked — and that made it the one bar entry whose
level was a different height, so arriving at it pushed the help line
and the footer ten rows down and leaving it pulled them back. The
interface no longer reads the terminal's HEIGHT at all. ⚠️ The spec
could not see this: its state has no flags, so the pane drew its empty
line whatever the rule was. The test that guards it now loads forty.
🔴 The window start is DERIVED from the cursor (`windowStart`), never
remembered: a scroll offset in state is a second place the position
lives, and the two drift the moment the list changes under it — a
search pruned, a project added.
⚠️ The edges say there is more and cost no row: three visible rows
cannot spare one for a scrollbar, so the marker column carries it —
`↑` on the top row, `↓` on the bottom, and the cursor `›` wins over
both, which it can because a centred window keeps the cursor off the
edges.

🔴 **TWO LEVELS, BECAUSE A LOG IS NOT ONE ANSWER.** The first Enter
OPENS a saved search as a list of its sources, one line each with
sixty characters of the quote beside it; the second prints the whole
quote into the scrollback. Printing the log on the first Enter put up
to 37 quotes on screen at once and buried the one being looked for.
⚠️ It is the only entry whose two levels show different things, which
is why `barRows` special-cases it and `hintOf`, `emptyOf` and
`pathOf` all take the level: the same pane is "nothing searched yet"
at level 0 and "that search found nothing" at level 1, and the
breadcrumb has to name WHICH of fifty logs is open.
⚠️ Opening it is a LOAD, not a read of something held: a log carries
every quote it found, and fifty of them parsed to draw a list of
prompts would be megabytes for one line each.
🔴 A row is keyed by `id` where it has one. A project and a link are
their names; a saved search is a file whose label is the PROMPT, and
the same question asked twice is two files with one label — React
warned about the duplicate key on the real history and is free to
collapse such rows, which puts the cursor on a row that acts on the
other file.

🔴 **AND AN `openList` ENTRY HAS NO LEVEL AT ALL.** A solo entry whose
pane is a LIST puts that list straight under the bar (`barRows`), so
"Active project" is ↑↓ and Enter — it used to be two Enters, neither of
which chose anything, before the arrows could reach a project.
⚠️ Such a level walks `nav.row` and not `nav.sub`: the rows are the
command's, and `sub` has nowhere to point when the entry has one item.
⚠️ A solo entry with no list draws nothing — one row repeating the bar
entry above it, word for word, is noise — and `MENU_ROWS` is a
`minHeight`, so the space stays and an open list may still be longer.

🔴 **WHILE A COMMAND RUNS, ESC IS THE ONLY KEY.** The menu is not
drawn at all — the status stands in its place at the same height and
the help line says so. `act()` refuses a second command anyway, so
every other key was already a key that did nothing; what it still did
was move the cursor, and a menu walking under a command that is not
listening is how a busy program comes to look broken. A command that
actually fired also leaves the menu at the TOP level: what it did is
in the scrollback, and staying one Enter from running it again is how
a project gets deleted twice.

🔴 **WHAT A COMMAND SAID GOES INTO THE SCROLLBACK** (`printed` in the
reducer, through `<Static>`), not into a line of the live frame that
the next command overwrites. A run can take forty minutes and a person
looks away; "deleted: work" has to still be there when they look back.
⚠️ The list is APPEND-ONLY and that is a contract: `<Static>` renders
an item once and counts what it has seen, so a list that ever shrank
or reordered would reprint the whole session. It lives in the state
and not in the screen — a `useState` + `useEffect` pair accumulating
it was one render behind and would be rebuilt by any second renderer.

🔴 **TWO VALUES A KEY HANDLER MUST NOT READ A RENDER LATE.** The draft
is cleared inside `go` and inside `spend`, never in an effect: Enter
reads `text.current`, and a `useEffect`/`setDraft('')` leaves that ref
holding the old text until the next render. Two keys in one tick then
act on text the screen has already stopped showing — a name typed for
"Create" submitted by "Rename", or one Enter submitting twice. Both
are covered by same-tick tests that write the keys in one batch.

🔴 **`screenMain.spec.tsx` MEASURES THE FRAME AT `DEEPEST`**, and its
fake stdin feeds keys through a QUEUE and a `readable` event — ink
reads stdin in paused mode and never drains a stream that only emits
`data`. Two traps the test itself fell into: it asserts the
confirmation line is on screen before measuring anything, so it cannot
pass by measuring the opening frame; and it picks the TALLEST write,
not the longest, because the bar is the widest frame (79 cells on one
line) and also the shortest.
⚠️ Esc immediately followed by an arrow in the SAME write is NOT two
keys: ink holds a lone `\x1b` waiting for the rest of the sequence, so
the parser merges them. That is real terminal behaviour, not a test
artefact — a test that batches them is testing something no terminal
sends.

🔴 **`incrementalRendering` IS OFF, AND IT WAS TRIED.** It writes only
the rows that changed, which is exactly what a frame carrying sixteen
unchanging rows of colour wants — but ink's diffing writer rewrites a
line from the first column that DIFFERS without erasing the tail
(`ragana › CAgents` stepping from "Content" to "Agents"), and appends
a frame whose height changed below the old one instead of over it:
two bars and two help lines on screen. Both reproduce when the stream
is replayed through a VT at 30 rows. Measured over five keypresses
while the picture was still drawn: 34 150 bytes repainting against
10 126 with diffing on. A correct frame is not negotiable and the
cheap one was. The picture is gone now and the frame is 7 lines, so
the bill it was paying for no longer exists — but the defect in the
writer does, and that is why the flag stays off.

🔴 `src/tui/terminal.ts` and `RAGANA_PLAIN_UI` are DELETED. The flag
dropped the three header glyphs on JediTerm, where a Swing renderer
reaches for a fallback font for each of them — which mattered when
they were three of the frame's ten lines and does not when the frame
is twenty-five and sixteen of those are per-cell colour. A switch
kept past its reason is a second way for the screen to look with
nothing left to justify it.

🔴 **THE FRAME MUST FIT THE TERMINAL, and that is a correctness rule
rather than a taste call.** Ink can only diff a frame the window can
hold; one row taller and it clears the screen and repaints every line
on every key — the exact lag this interface was reported for. Measure
it again whenever a row is added. It is 7 lines today, which is the
whole reason the height guards (`MIN_ROWS`, `MIN_COLS`) could go with
the picture: there is nothing left that a terminal cannot hold.
⚠️ Emoji width is the terminal's own business — 🖥️ has a variation
selector and is drawn one cell wide by some, two by others — so a
glyph that has to line up sits in a fixed-width box.

←→ walk the bar, ↑↓ walk a list, Enter goes one level in and runs the
command where there is nothing left to walk into. Esc goes back one
level, cancels a running command, or closes the options panel, in
that order.

🔴 **THE MENU IS A TABLE, IN `src/app/menu/`.** Every entry names an
action and every action is one CLI call: the screen walks the table and
calls what an entry names, it never decides what a command does. A new
command is an entry plus an action, never a branch inside a component —
which is the same rule that keeps the skill and the hook from drifting
from the command line.

🔴 **A destructive entry asks, with two buttons, and the cursor starts
on `No`.** "Delete" opens a level that names the project and offers
`Yes` / `No` side by side — ←→ pick, Enter answers, `No` goes back —
because the CLI's own confirmation needs a TTY the child process has
not got, so the action passes `--force` and the question is asked
here. 🔴 THE DEFAULT ANSWER IS THE WHOLE GUARD: it replaced a field
that ran nothing until the word `yes` was typed in full, which is
strictly stronger, so Enter, Enter must still do nothing.
`screenMain.spec.tsx` proves both halves and the break test confirms
them — a default of `Yes` fails two tests — because the expensive
place to find out is somebody's index.

🔴 **The third column's rows come from the CLI**, not from anything the
screen remembers: the projects are what `--projects --json` answered,
the links are what `--status --json` did. And moving the cursor in the
first column resets the other two — a row index kept from the list it
has left is how a delete hits the wrong thing.

**The last two entries are about the PROGRAM, not a knowledge base.**
`🚩 CLI flags` prints the command's own `--help` into the scrollback —
a flag list written in the interface would be a second index, and the
one that forgets the flag added yesterday. `💻 Project repo` prints
`homepage` out of package.json, the same URL the registry page links
to, and runs no command at all: there is nothing to ask the CLI for,
and a URL typed into the interface is the copy that goes stale the day
the repository moves.

**`Agents` is the three ways a model reaches this base**, and they
answer different questions: the hook attaches excerpts to EVERY prompt,
the skill lets the model decide for itself that a question is worth a
search, and `/ragana-search` is for when a PERSON has decided. The
command exists twice because the editors keep it in different places
and only one of them has skills:

| entry | writes | carries |
|---|---|---|
| Install skill | `<dir>/settings.json` + `<dir>/skills/ragana-search/SKILL.md` | the hook and the skill |
| Claude /ragana-search | `<dir>/commands/ragana-search.md` | APPLIES the skill, and the rules as a fallback |
| Codex /ragana-search | `~/.codex/commands/ragana-search.md` | the rules themselves — Codex has no skills |

🔴 **`<dir>` IS `~/.claude` AND IT USED TO BE `./.claude`.** The hook
and the skill carry the PROJECT they were installed with
(`--project`), so a copy per repository bought nothing and cost a
reinstall in every one of them — while each stale copy went on running
on every prompt typed in that folder, failing in the hook's one
failure mode, which is silence. The project remains a choice:
`--install claude --local`, and in the interface the first two entries
are a two-row list, `Global` and `Current project`, each with the path
beside it. 🔴 **THE PATHS COME FROM `--status --json`**
(`install.global`, `install.project`), like `defaults` and for the
same reason: a screen that built them itself would be a second answer
to "where did it go". The cursor starts on `Global`, which is what the
command does with no flag, so Enter straight through agrees with the
command line. ⚠️ A project's own `.claude/` wins over the home one
where both exist — that is Claude Code's precedence, not ours, so an
earlier local install keeps answering until it is removed.

🔴 **WHAT THEY SAY THE SAME WAY IS ONE FILE EACH**
(`src/agentic/blocks/`, substituted by `render` in
`install.ts`): a wrapper carries only the frame its host needs —
frontmatter, headings, `$ARGUMENTS`, which calls to show — and names
`{{QUERY}}`, `{{ANSWER}}` or `{{RULES}}`. The three used to paraphrase
the same four things at three lengths, and the short ones had quietly
dropped two of the five answering rules; the Claude command's
"fallback" was a one-sentence compression of them. Blocks resolve
BEFORE `{{RAGANA}}`, so a block may name the call, and an unresolved
`{{…}}` throws rather than shipping into somebody's editor as text a
model reads as an instruction. A block is a STATIC import, like every
other file this package locates at runtime.

🔴 The Codex one lands in the HOME directory, not in the project: that
is where Codex keeps custom commands. Newer versions read
`~/.codex/commands/` and older ones `~/.codex/prompts/`, so whichever
is already there wins and a fresh install gets the current name.

🔴 **Answers go through `<Static>`, the live frame stays small.** Ink
redraws its frame in place, so a frame taller than the terminal is
redrawn into a window that cannot hold it — and a citation is the whole
quote, five of which pass a screenful easily. `<Static>` prints an
answer once, ABOVE the frame, where the terminal's own scrollback keeps
it: real scrolling instead of a viewport of ours, and the previous
search is still readable above the question. The first TUI paged
instead and took seventeen presses of Enter per search, which read as a
freeze.

**The options are a panel again** (`Ctrl+O`), after being deleted with
the window and asked for back. It is a list the cursor walks: ↑↓ pick a
field, ←→ walk a choice or flip a toggle, typing fills a text one,
Ctrl+O or Esc puts it away. It replaces the QUESTION and not the
screen — unmounting the search screen would unmount its `<Static>`, and
a fresh `<Static>` reprints every answer of the session.

🔴 **The panel has no defaults of its own, and its two halves are not
the same kind of thing.**

The SEARCH half is this session's: `mode: 'hybrid'` and empty strings
for `k`, `min-score` and `max-chars`, and `searchFlags`/`blockFlags`
send NOTHING for a value equal to the command's. `test/options.test.ts`
opens with exactly that assertion, because a panel is otherwise the
second place where five lives. 🔴 An empty field now SHOWS the number
the command would use (`5 (default)`, `0.811 (default)`) — read out of
`--status --json`'s `defaults`, which the CLI builds from the modules
that APPLY those numbers. "the command decides" told nobody what it
had decided, and writing `5` into the panel would be the second copy.

The INDEXING half belongs to the CORPUS and is SAVED, per project, in
`projects.json` — `{media, asr, lang}`. Which languages the scans are
in does not change between two runs, and a person retyping it every
time indexes an archive in the wrong alphabet and never finds out. The
flow is one way round: `projects.json` → `--status --json` → the panel
renders → a change calls `--settings` → the file changes → the next
`--status` reads it back. 🔴 The interface never touches the file, the
same rule that keeps every other screen from growing a second idea of
what a command does, and `--index` takes its values from there rather
than from flags the panel passes — a language set once has to apply
when somebody indexes from a terminal too.

⚠️ Three details that are each a defect avoided. `--settings` with no
setting flag PRINTS and with one REPLACES the whole block, so
`settingsFlags` sends every field including `--no-media`: a flag left
out would read as "off". Writes do NOT go through `act()`, which
refuses a second command while one is in flight — two quick presses of
→ would have dropped the second and stored what the panel is not
showing; they queue instead. And the text field is written when the
panel CLOSES, not per keystroke: `useEffect` with `actions` in its
dependencies re-ran its cleanup on every render, which is one process
per frame, so the callback is held in a ref and the dependency list is
empty.

🔴 **`saveProjects` PATCHES.** The same file holds `current`, which
every `--project` writes — written whole it erased the settings of
every project on an ordinary command that says nothing about them.
Covered by an e2e check that switches projects and reads the languages
back.

🔴 **AN UNPREPARED MACHINE GETS ONE BUTTON, not a shell script.**
`gui` used to be in the CLI's `NEEDS_ASSETS`, so starting ragana on a
fresh machine downloaded the models and scrolled a shell script where
a program was expected — and if it failed there was no interface left to
say so. The TUI starts regardless now: `--status --json` answers
`ready`, and on `false` the whole screen is
`📥 Install models and tools locally`, which runs `--setup` with the
scripts' own output as the progress line. The way OFF that screen is
the refresh the action ends with — the status changes, so the screen
does, which is also what happens when somebody prepares the machine
from another terminal.

🔴 **ONLY AN EXPLICIT `ready === false` GATES** (`firstScreen` in
`src/app/app/app.logic.ts`, where a test can reach it — `App` builds
its own state and cannot be handed one). The first version also held
the screen back until the status answered, to avoid mounting the menu
and replacing it; that turned a FAILED `--status` into a permanently
blank terminal, because the state keeps `status: null` and the warning
it logged is rendered by the menu that was never drawn. A frame of
menu before the setup screen is the smaller price. A CLI too old to
report `ready` goes to the menu for the same reason.

⚠️ `--setup` is NOT `npm run setup`. That one opens with `npm install`,
which in an installed package has nothing to install and would pull
the 315 MB of devDependencies this project went to some trouble not to
ship. It runs the three scripts that command ends with: the models,
the ONNX runtime, the external programs.

🔴 **EVERYTHING THE PROGRAM USES IS FETCHED THERE, and two things used
to be left out of it.** Florence-2 was "optional" — true while it was
reached through `--ocr florence`, false since the engine picker went
and an image tesseract finds no text in is described as a matter of
course. Whisper was documented as "downloaded from a CDN on first
use", and the web build of Transformers.js has NO filesystem cache
(`env.useFS = false` in `runtime.ts`), so first use meant every
PROCESS: 77 MB per indexing run that touched a video, and an outright
failure with no network. Both are in `ASSETS` now, both are in
`missingAssets`, and `--status` has no "comes over the network" line
left to print. ~520 MB in total, once.
⚠️ `base` and only `base` of the three whisper sizes: it is what the
panel starts at, and all three are 370 MB for a choice most people
never make. `src/cli/asr.ts` serves whatever is on disk and falls
back to the CDN only for a size that is not — by reading the
directory, because the size is chosen at runtime and there is no fixed
set of names to write down. It is the pattern `assets.ts` now follows
for everything else.

🔴 **THE PROGRAMS CANNOT BE A GATE OF THEIR OWN.** Unlike the models
they may legitimately never arrive: no brew, or the person declined.
A check that fired on their absence would nag on every command
forever, so the automatic path in the CLI is keyed on the MODELS —
`ensureAssets` fires once, and while it is installing anyway it is the
one moment where offering the rest costs nothing.

🔴 **`--home` REACHES THE CHILDREN, and it did not until it was
measured.** The interface spawns this program for every command it
runs, and a child resolves its base with `baseDir()` — RAGANA_HOME or
the cwd — knowing nothing of a flag its parent was given. So
`ragana --home /elsewhere --gui` opened a screen onto /elsewhere
whose every command read and WROTE the default workspace. `scopeToHome`
sets the variable before the TUI starts; the environment is what a
child inherits, so one assignment closes it. Found the way it would
have been found in anger: an "isolated" check that turned out to be
editing the real base.

🔴 **Ctrl chords, not function keys.** The commands were F2 and F5
under opentui; ink does not decode function keys, so F5 arrives as an
escape sequence that reads as Esc plus letters — it would have
CANCELLED a run instead of starting one. Ctrl+B and Ctrl+A are avoided
too: they are the tmux and screen prefixes and never reach us inside
one. Enter searches, Ctrl+G builds the block an agent gets, Ctrl+R
indexes, Ctrl+O opens the options, Esc goes back, Ctrl+C quits — and
`screenMain.consts.ts` keeps
the keys and the help line next to each other, because a key that is
not in the help does not exist.
🔴 **Ctrl+S REACHES A RAW-MODE APP.** It is XOFF to a cooked terminal
— the key that freezes output — and that is why it looks unusable;
`setRawMode(true)` clears IXON, so it arrives as 0x13 like any other
chord. Verified in a pty before it was bound to anything.
⚠️ The help line no longer fits 80 columns: it is 85, and the bar
above it needs 120. `Ctrl+O opts` left it when `⚙️ Settings` joined
the bar — a chord whose destination is a visible entry does not need
the line's space twice.

**The logo was a grid of colours, not an image, and it is deleted.** If
it ever comes back, `git log` has both the technique and the traps. A
terminal cannot show a PNG; the libraries that pretend otherwise need a
graphics protocol it may not have (kitty, iTerm2, sixel) or decode an
image at startup. Half-block rendering — one `▀` painted with two
colours, the upper pixel and the lower one — needs neither, so the
picture shipped as 12 lines of hex, one per terminal row. It had to be
skipped in a terminal too narrow for the text beside it, too short to
hold the whole frame, or under `NO_COLOR`, where every cell comes out
the same grey.
⚠️ A pty with no size reports `columns: 0`, not `undefined`, so `??`
left it hidden on exactly the terminals that could draw it. Zero means
unknown — which is still true of anything else that reads the width.

🔴 `RAGANA_PLAIN_PROGRESS=1` is not optional in `src/tui/bridge.ts`.
The child only emits progress when it believes it is writing to a
terminal, and a pipe is not one — without it a forty-minute index looks
frozen.

🔴 **Esc cancels, and with SIGTERM.** `cmdIndex` catches it and stops at
the nearest safe point — between files and between embedding batches —
so the answer comes in seconds and not in minutes. An interrupted file
is NOT written and stays out of the registry, so the next run takes it
from the beginning. Exit code 130.

Arguments reach the child as an ARRAY (`Bun.spawn`), so a quote or a
question mark in a query is just a character. The window needed a
command STRING and therefore POSIX quoting; that quoting went with it.

What went with the window and did NOT come back: the native dialogs —
`pickFolder`, `pickFile`, `copyText` and the `confirm` box. A path is
TYPED here and a deletion is confirmed by typing a word, which is the
whole difference the terminal makes, and it is why the dialogs could be
deleted rather than replaced. The `--project`/`--home` scope module is
gone for a different reason: 🔴 the CLI REMEMBERS the current project
in `projects.json`, so the screen switching is `--project <name>
--status` and nothing is held on this side to go stale.

### src/app/ — the state, apart from the renderer

```
app/        app.d.ts app.consts.ts app.logic.ts   the state, the reducer, the context
actions/    actions.d.ts actions.logic.ts         the shared shape of a command
  search/ agentBlock/ indexing/ refresh/          one folder per action
  project/ content/ agents/                       …and one per group of them
menu/       what the interface can do, as a table of entries and actions
options/    the panel's values, and the flags they become
bridge/     the \x01 protocol, ANSI, exit codes, parsing
citation/   the coordinate and the via labels
tools/      the external programs, in one line
```

One folder per concern, each with its `<dir>.d.ts`, its
`<dir>.consts.ts` when it has constants, and its `<dir>.logic.ts`.

🔴 **`createActions` takes a `run` FUNCTION, not a bridge object.**
There was a `Bridge` interface with six methods, because the window
answered them with native dialogs; with one shell the other five had no
caller, and an interface with one implementation is a layer that costs
a file to read. What it must NOT become is an import of
`src/tui/bridge.ts` from `src/app/` — that is the line that would make
the state renderer-specific again.

🔴 **`act()` is the single place that handles busy, errors and idle.**
An action that did it itself would be the one that forgets, and the
screen would stay busy forever after a failure nobody saw.

**No second defaults.** A flag is sent only when its value differs from
what the command already does (`src/app/options/`), the exit codes the
state treats as answers are checked against the CLI's table by
`test/app.test.ts`, and the `via` labels come from `src/core/cite.mjs` —
the block a model reads, the badge on screen and the line `--search`
prints are the same three words. Each of these was two copies that
happened to agree.

🔴 **A key handler reads state through a REF, never from the render.**
`busy` was the first (a double click got through on the stale value);
the panel's cursor and options are the second. Keys that arrive before
the next render reach the SAME closure, so ↓ then → stepped the field
the cursor had just left, and → → moved a choice one place instead of
two. Covered by `screenOptions.spec.tsx`, which writes them in one
batch on purpose.

What is NOT in the shell, deliberately: the progress protocol, the exit
codes (`4` nothing matched, `3` empty index) and the JSON parsing.
Getting those wrong twice is exactly how a second surface starts
answering differently from the command — which is what happened, and
why they live here and not in `src/tui/`.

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

`src/cli/session.ts` is what remains: one search path shared by `--search`,
`--context` and `--hook` — and through the first two, by the skill.
Every consumer is a one-shot process now that MCP is gone, so a session
builds its index once and exits with it; there is nothing to invalidate
and no staleness to track.

### Cross-language search: two barriers, three rejected fixes

A query in one language against documents in another **does not work**,
and will not be made to work by tuning. Two independent barriers:

- the embedder's cross-language signal is 0.05–0.07 weaker and falls
  under `minScore = 0.811`;
- BM25 cannot match across languages at all, so such a hit is always
  `via: 'vector'`, never `'hybrid'` — and the injected block carries
  only what both arms agreed on, so it stays empty whatever the
  threshold.

A **mixed** base is a different thing and works fine: Russian notes
with English terms in them match on both arms. That is what this
project's own corpus looks like.

🔴 **Three fixes were measured and rejected. Do not re-propose them.**
Cosines are against indexed chunks, which is what the system compares —
measuring against whole documents overstates them by ~0.05.

| fix | why it fails |
|---|---|
| per-result threshold shift ("+Δ when the scripts differ") | nothing to separate: same-language relevant starts at **0.790** while same-language junk reaches **0.814**. The classes overlap; Δ=0.1 admits cross-language noise whose floor is 0.694 |
| translating the query | only valid for a monolingual base. On a mixed one it trades languages: the Russian phrasing found `франшиза.txt` and missed the equally good `deductible.txt` |
| bigger chunks at index time | merging a chunk with its neighbours **lowers** the cosine in 4 cases of 5, by up to 0.04 — E5 mean-pools, and neighbouring text pulls the vector away. Splitting in half is worse too. 900 characters is already near the optimum |

What works costs no code: **ask in both languages in one string**
(measured — returns both files). The `ragana-search` skill says so.

`mergeAdjacent` (`core/cite.mjs`) is unrelated to this and is fine: it
runs AFTER the threshold, so it can never rescue a filtered-out chunk.
When neighbours do land in the results it yields a contiguous quote
instead of two fragments (+32 % characters, measured) and sometimes
frees a slot for one more file.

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
  (`GC_EVERY` in `src/cli/search.ts`). Tokenising twenty thousand chunks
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
because the embedding cache (`src/cli/cache.ts`) shares the same database
and writes the query's vector on every search. The process was
invalidating itself. So `runIndex` stamps `meta.generation` at the end
of a run, and `SearchSession` compares that.

**Outside Claude Code the tool is a command**, and the exit code is the
interface: `0` found, `4` nothing matched, `3` empty index.

🔴 **The calls an agent makes have PRESET SHORT FORMS, and they exist
for the token bill.** `ask "…"` is `--context "…"`, `find "…"` is
`--search "…" --json`; `index` and `projects` likewise (`VERBS` in
`src/cli/main.ts`). A model writes every call out token by token and
reads the skill that teaches them, so the shape is what costs. The
flags are unchanged and still work — a verb EXPANDS into them before
parsing, so there is one parser and one meaning per call. ⚠️ The verb
is expanded after a LEADING `--project`/`--home`, because that is the
shape `--install` writes (`ragana --project work ask "…"`); reading
only argv[0] left it unexpanded and the skill's every call silently did
nothing.

🔴 **The skill prints the SHORT command when PATH resolves to this
package** (`skillCommand` in `src/cli/install.ts`): `ragana` instead of
two absolute paths, checked by comparing realpaths so a different
installation on PATH cannot capture it. The HOOK keeps the absolute
command — it runs with the editor's environment, not a login shell's,
so a PATH lookup there fails silently, and silence is the hook's only
failure mode. The skill's own text is kept short for the same reason:
it is loaded into context every time it triggers. `--hook`
also accepts a bare prompt on stdin when the input is not the event
JSON — that is what lets any wrapper (Open WebUI, LibreChat, a local
proxy) use it. The integration recipes for local runtimes, with the
resource trade-offs, live in README's "With a local model"; keep them
in step when a flag or an exit code changes.

🔴 **The hook's only exit code is 0 and its only failure mode is
silence.** It sits between a developer and their own message: no index,
nothing found, a crash — all of them print nothing and exit 0, and the
reason goes to `<project>/hook.log`, because stdout IS the model's
context. `--install claude` writes ONE hook, `UserPromptSubmit`, with a
15-second timeout — generous because the search runs in the hook's own
process. A prompt shorter than 8 characters is skipped without
searching: it is an acknowledgement, and 1.4 s is too much to spend on
"ок".

🔴 **AN AGENT SURFACE NEVER CHOOSES THE PROJECT FOR EVERYBODY.**
`--project` is remembered in `projects.json` — except for `--hook` and
`--context` (`UNASKED` in `src/cli/main.ts`), which carry the project
they were INSTALLED with and run unasked. Remembering that moved the
active project out from under the person at the interface on every
prompt they typed: a hook installed with `--project default` kept
dragging a workspace back to an empty project while its owner worked
in another one, which read as the interface losing its state at random.
They still search the project they were given; they just do not get a
vote on the current one.

🔴 **AND THE INSTALLER RECOGNISES ITS OWN HOOK BY THE PROGRAM, not by
the exact command string** (`ourHook` in `src/cli/install.ts`).
Idempotency used to compare the whole line, so anything that changed
it — the CLI moving from `src/main.ts` to `src/cli/main.ts`, a
different `--project` — left the old entry in place and added a
second. Both then run on every prompt and the stale one fails in
silence, which is the hook's only failure mode. Found with two entries
in a real `settings.json`, the first pointing at a file that had not
existed for weeks.

**The block itself** (`src/cli/context.ts`) states that it is data and not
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
--json` show weak leads, because there somebody asked.

🔴 **ONE ARM CANNOT AGREE WITH ITSELF**, so `--mode vector|lexical`
turns the rule OFF (`requireAgreement: false` in `cmdContext`).
Honouring the mode without that would make the block permanently empty
instead of narrow. ⚠️ `--mode` and `--no-expand` did not reach
`--context` at all until this was measured: the two blocks came back
byte-identical, so a caller asking for "words only" silently got
meaning+words.

🔴 **AND A CORPUS FLOOR IS NOT THE MISSING GUARD — MEASURED.** A
project holding only the stub `README.md` that ragana writes into a
new `knowledgebase/` answered "translations for Byline feature" at
**0.03279 = 2/61**, the maximum RRF can produce, while the project
that really holds those documents returned single-arm hits at 1/61 and
correctly said nothing. The obvious reading — with one candidate both
arms are forced to agree, so refuse to inject below some corpus size —
was written down as a gap and then measured, by building projects of
1, 2, 4, 8, 16 and 32 real documents and running seven junk prompts
through `--hook` against each:

| documents | chunks | junk injected |
|---|---|---|
| 1 | 4 | **0 / 7** |
| 2 | 4 | **0 / 7** |
| 4 | 27 | 3 / 7 |
| 8 | 47 | 3 / 7 |
| 16 | 102 | 4 / 7 |
| 32 | 423 | 2 / 7 |

Leakage does not fall as the corpus grows, and the smallest corpora
leaked NOTHING. A floor would have been a threshold with the evidence
against it. What leaks at every size is the same two instruction-shaped
prompts — "run the tests", "commit this and push the branch" — which
is the finding at the top of `src/cli/install.ts`: no retrieval
statistic separates a command from a question, which is why the skill
exists. The real cause of the stub incident was indexing OUR OWN file;
`isOwnReadme` fixes that, and the one-document case is not a case.

🔴 **`via` comes from `kinds`, never from a list's position.** `link()`
used to read `ranks[0]` as the word index and `ranks[1]` as the vector
one, while `src/cli/search.ts` pushes a PAIR OF LISTS PER SUB-QUESTION and
skips the arm a `--mode` turned off. So `--mode vector` labelled all
five citations `lexical` — "words only" for a search in which BM25 never
ran (measured 5/5 wrong) — and in a split question an excerpt both arms
ranked came back `vector`, which the agreement rule then drops from an
agent's prompt (2 of 8 labels wrong on a real two-part query). Whoever
adds a list to the fusion adds its kind in the same place.

## What is easy to break

- **`npm run typecheck` checks `src/cli/` ONLY AS FAR AS IT IS
  IMPORTED.** `include` covers `src/core/**`, `src/app/**`,
  `src/tui/**` and `test/**/*.mjs` — and since `src/tui/paths.ts`
  imports `expandHome`, the three files reachable from it
  (`projects.ts`, `workspace.ts`, `atomic.ts`) are compiled too. That
  is why `allowImportingTsExtensions` is on: `src/cli/` imports itself
  with an explicit `.ts`, which bun runs and tsc refuses by default.
  Everything else in `src/cli/` is still checked only by bun compiling
  it as it runs, so when changing it, run the e2e.
- **Nothing the program fetches is in the repository** — the models and
  the vendored runtime (388 MB + 54 MB, once) live in `~/.ragana`, and
  `temp/` is still in .gitignore whole for whatever a run leaves behind.
  Without them not even `npm run dev` searches: `src/cli/setup.ts`
  checks the markers before the commands in `NEEDS_ASSETS` and runs the
  same three scripts `--setup` does.
  ⚠️ `gui` is NOT in that list: the interface starts unprepared on
  purpose and offers a button instead — see the setup screen above.
  🔴 **THE PATHS USED TO BE STATIC `with { type: 'file' }` IMPORTS, and
  the npx cache is why they are not.** Such an import is resolved
  relative to the importing FILE when the module loads, and the
  specifier has to be a literal — so the 520 MB had to sit inside the
  package, and npx gave every version its own copy. `$HOME` cannot be
  written as a literal specifier, so they are `join(storeDir(), …)`
  now, which is what `src/cli/asr.ts` has always done for whisper. What
  went with them: the load-time crash (`missingAssets` says it in
  words instead), embedding into a compiled binary (nothing builds one
  — there is no `bun build --compile` in any script, and `git log` has
  the form), and `src/cli/assets-florence.ts`, a module that existed
  ONLY because a static import made 275 MB of weights a precondition
  for a plain search. `FLORENCE_FILES` is in `assets.ts` beside the
  rest, and `src/cli/vision.ts` is still its only reader.
  🔴 The paths exist in three places that must agree: `assets.ts`, the
  `marker` of each entry in `ASSETS`, and the defaults in
  `tools/setup-model.sh` / `tools/vendor.sh` — which the program passes
  explicitly as an argument, so the defaults only serve a person
  running those scripts by hand. A test checks the markers against an
  empty tree.
- **The directories are portable; the SETUP is not.** Every directory
  the program makes is `join(homedir(), '.x')` and never a pasted `~`
  or slash — `~/.ragana` (the store and the projects), `~/.claude` (the
  hook, the skill, the command), `~/.codex` (Codex's command). On
  Windows that is `C:\Users\<me>\.ragana`; a dot-prefixed directory is
  legal on NTFS and both editors read exactly those paths. The rest of
  the file-name discipline is already there for the same reason: a
  history file is `hh-mm-ss` and not `hh:mm:ss` (`:` is forbidden on
  Windows, and the format had to sort lexicographically anyway), a
  project name is validated against the whole Windows-forbidden set,
  relative paths are normalised to `/` where they are produced
  (`scanDocs`, `asr`), `--add` makes a junction rather than a directory
  symlink (no administrator rights), `--open` branches per platform and
  `TOOLS` carries brew / apt / scoop. `test/workspace.test.ts` holds
  the two invariants that can be checked from here.
  ⚠️ **WHAT IS NOT PORTABLE IS `--setup`**: it spawns
  `sh tools/*.sh`, so on Windows it needs a POSIX shell (Git Bash) —
  without one the models cannot be fetched by the program itself,
  though a store copied into `~/.ragana` works. Nothing else needs
  `sh`. ⚠️ And all of this is READ, not RUN: the suite only ever
  executes on macOS here, so the Linux and Windows halves are an
  argument from the code and not a measurement.
- **`src/cli/runtime.ts` holds five deliberate Transformers.js workarounds**
  (substituting `process.release` before the import, the web build
  instead of node, `numThreads=1`, `wasmPaths` as a `file://` URL). Each
  is confirmed by a failure and described in the file's header. Do not
  "tidy" them.
- **The external programs are listed ONCE** in `src/cli/tools.ts` (`TOOLS`):
  `pdftotext`, `pdftoppm`, `tesseract`, `ffmpeg`, `ffprobe`, `magick`.
  Both `--status` and the TUI header take them from there. `npm run
  setup` installs them (through brew by itself, otherwise it prints the
  command). A second list lives in `tools/setup-tools.sh` (it has to
  work even without bun) — a test checks that the two agree. Presence
  has to be checked explicitly: every call goes through `.nothrow()`, so
  a missing program is indistinguishable from "no text found".
- **The models and the runtime are the same kind of list**: `ASSETS` in
  `src/cli/setup.ts` (e5, florence-2, whisper-base, onnxruntime,
  transformers). Both the readiness check (`missingAssets`,
  `ensureAssets`) AND the display (`assetStatus` in `--status` and the
  interface's `ready`) come from there, and NOTHING is left out of the
  check any more — see the setup screen above for what "optional" and
  "on first use" each cost. The markers are relative to the STORE
  (`~/.ragana`), not to the package.
  🔴 `adoptLocalAssets` moves a `temp/models` / `temp/vendor` an older
  version left inside the package before anything is fetched: a rename
  is 520 MB cheaper than a download, and every copy installed before
  this layout has one. Silent when it fails, because the only way it
  can is a cross-device rename — where fetching again IS the answer.
- **🔴 The path for tesseract has to go through `realpath`** (`ocrPath`
  in `extract.ts`). Leptonica inside tesseract rewrites absolute paths
  that start with `/tmp` onto the system temporary directory — on macOS
  that is `/var/folders/…`, and the file is "not found". Because of
  that, OCR of scanned PDFs did not work on macOS at all: the pages were
  rendered into `/tmp`.
- 🔴 **A runtime dependency is judged by what it DRAGS IN, not by what
  it weighs.** `@huggingface/transformers` is 14 MB and exactly ONE
  file of it is ever loaded (`transformers.web.js`, 1.1 MB, by absolute
  path — see `src/cli/runtime.ts`), but it hard-depends on
  `onnxruntime-node` (288 MB) and `sharp` (27 MB). The native runtime
  is the one that does not link on musl, which is the whole reason for
  the web build — so every `npx ragana` downloaded 288 MB that can
  never run, and `setup-model.sh` then deleted it again. It is a
  devDependency now, as is `onnxruntime-web` — 140 MB of which 54 is
  ever loaded. **`dependencies` is `bun` and nothing else**, and every
  file that runs is taken by `tools/vendor.sh`: copied from
  `node_modules` in a development tree, fetched from the CDN where
  there is nothing to copy from (same bytes, verified by sha256).
  `onnxruntime-common` is bundled rather than copied — 85 files of ES
  modules with relative imports — from the package in a development
  tree, from its 60 KB tarball otherwise. The versions are read out of
  `package.json` rather than written into the script: a vendored
  library from one release against a runtime pinned by another is the
  mismatch nobody finds. **Measured by really installing the tarball:
  156 MB — bun 132, the interface 24 (es-toolkit, which ink pulls in,
  is 18 of them), ragana itself 516 KB — plus 54 MB of ~/.ragana/vendor
  on first use.** The interface used to cost 72 MB: `@opentui/core` brought
  typescript (23 MB) and react-devtools-core (16 MB) with it, and that
  weight is most of why it is ink now.
  🔴 `ink` and `react` are plain `dependencies` and NOT optional. As
  optionalDependencies npm SKIPPED the old pair in silence, because
  `@opentui/core` declares `engines.node >= 26.4.0` and the machine had
  22 — an optional dependency whose engines do not match is not an
  error, it is simply absent, and the default command then died with
  "Cannot find module". If the weight has to come down further, the
  pattern is the one the models already use: fetch on first use, not on
  install.
  ⚠️ A stale `~/.ragana/vendor/` is never refreshed from the CDN. Bump
  a pinned version and `rm -rf ~/.ragana/vendor`; a development tree re-copies
  from `node_modules` every run and cannot have the problem.
- **The package is not proved by running it from the repository.**
  🔴 Four separate failures showed up only after really installing the
  tarball — vendor.sh's hardcoded path, the readiness markers, the
  literal imports in `src/cli/assets.ts` (which resolved in the
  repository and nowhere else), and `"files"` losing `src/core/` when
  the core moved under `src/`: every command imports it and the
  repository has it anyway, so only `npm pack --dry-run | grep src/core`
  saw it. That last class is now gone by construction: with
  no runtime dependency left there is no hoisted layout to repair,
  those imports point inside our own package, and `tools/link-deps.mjs`
  with its postinstall was deleted. Pack and install into a scratch
  directory anyway before believing a packaging change works.

## Style

A file's header explains **why this way and not another**, with a
measurement or a rejected alternative; `🔴` marks knowledge obtained
from a defect. That is not decoration — when changing such a place,
preserve the reason or update it along with the code. The rejected
decisions are recorded in `README.md` (the vector database; the
reranker — see `src/docs/RERANKER.md`) and in `src/docs/REQUIREMENTS.md`.
