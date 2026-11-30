# ragana

**[Web version → rchuvilev.github.io/ragana](https://rchuvilev.github.io/ragana/)** ·
[sources](https://github.com/rchuvilev/ragana)

Local RAG over a folder of documents. Drop files in — get answers with
verbatim citations and their source. Nothing leaves the device.

One core, three shells: **CLI**, **Android APK**, **Chrome extension**.

```sh
npm run setup                           # dependencies, models and external programs
ragana --add ~/Documents                # a link, not a copy
ragana --index
ragana --search "what is the deductible after an accident"
```

Inside an agent — the excerpts are attached to every prompt, and the
model decides which of them answer it:

```sh
ragana --install claude                 # two hooks into .claude/settings.json
ragana --context "question"             # the same block, for any pipe
```

## What it does

| | |
|---|---|
| formats | text, Markdown, CSV, HTML, **PDF with a text layer** |
| search | semantic (E5) + lexical (BM25), fused with RRF |
| citations | verbatim, with the file and the page number |
| updates | only what changed: new, edited, deleted, **moved** |
| privacy | fully offline once the model is downloaded |

## Measurements on a Redmi Note 10 Pro (Snapdragon 732G)

| operation | time |
|---|---|
| loading the model | 6.2–6.8 s |
| embedding one chunk | **205 ms** |
| indexing 3 files (18 chunks) | 47 s |
| search | **311 ms** (of which ~205 ms is embedding the question) |

Quality on a labelled set (12 questions, 18 chunks):

| method | R@1 | R@3 | MRR |
|---|---|---|---|
| BM25 | 5/12 | 6/12 | 0.48 |
| **E5** | **8/12** | 11/12 | **0.80** |
| hybrid + query expansion | 8/12 | 11/12 | 0.78 |

On this corpus pure E5 turned out no worse than the hybrid — BM25 is
weak here. On another corpus the ratio may be the other way round, which
is why the mode is chosen with `--mode vector|lexical|hybrid` instead of
being hard-wired.

## How it is built

```
core/      the core in plain JS — runs in Node, a WebView and an extension
node/      the Node adapters: filesystem walk, PDF, embedder
web/       the interface (shared by the browser, the APK and the extension)
android/   the WebView wrapper plus the SAF bridge
extension/ the MV3 manifest plus the service worker
```

### Why no off-the-shelf vector database

Measured (`node test/bench.mjs`), 384 dimensions:

| chunks | brute-force search | share of a query's cost |
|---|---|---|
| 1,000 | 1.0 ms | 0.23% |
| 20,000 | 19 ms | 4.2% |
| 50,000 | 47 ms | 9.8% |

Embedding the question costs 205–438 ms, so an index like HNSW would
speed up the few percent nobody notices anyway. Rejected: Voy (dead
since 2023), Orama (2.2 MB, everything in memory), wa-sqlite (OPFS is
unavailable in an extension — that settled it).

### Why hashes and not modification time

Android SAF preserves the source's mtime when copying, so an edited file
arrives with the old time and would never make it into reindexing.
Hashing costs 698 MB/s — a gigabyte of documents is cheaper than four
chunks. A side benefit: a moved file is recognised and **does not need
re-embedding**.

### Why citations cannot be invented

The model (when there is one) returns JSON with **references** to
chunks — it may produce headings, but not text. The validator rejects a
reference to a non-existent chunk and any interval out of bounds; on any
error it falls back to the raw results. A hallucination in the facts is
structurally impossible.

## Builds

| command | result | size |
|---|---|---|
| `npm run build:mac:intel` | `dist-mac-intel/` | ~520 MB |
| `npm run build:mac:silicon` | `dist-mac-silicon/` | ~520 MB |
| `npm run build:win` | `dist-win/` | ~520 MB |
| `npm run build:linux` | `dist-linux/` | ~520 MB |
| `npm run build:webpage` | `dist-webpage/` | 0.3 MB |
| `npm run build:npm` | `dist-npm/` | 0.3 MB (sources + bun) |
| `npm run build:plugin` | `dist-plugin/` | plugin + commands + skill |
| `npm run build:all` | everything at once | — |

The binary is **self-contained**: the embedding model, Florence-2 and
the WASM runtime are inside. That is not taken on trust:

```sh
npm run verify   # hides models/ and node_modules/, runs 6 scenarios
```

## Connecting to agents

One command installs two halves that answer different questions:

```sh
ragana --install claude   # a prompt hook and the ragana-search skill
```

**The hook never asks.** It attaches excerpts to every message,
labelled as data rather than instructions, with a coordinate and a
score on each — and the working model decides which of them answer the
question. That is how context arrives that nobody thought to look for.
It costs ~1.4 s and 1.6 GB of peak memory per prompt on a base of
20 510 chunks, because the whole search runs in the hook's own process.
Its only exit code is 0; when it has nothing to say, it stays silent.

**The skill is reached for.** It tells the model when to search on its
own and in its own words — which is the only way a command ("run the
tests") can be told from a question. 🔴 No retrieval statistic can do
that job: measured on a real base, "commit this and push the branch"
scores 0.0323 while a genuine question about code review scores 0.0318.
RRF saturates for anything both arms rank first, whatever it was about.

For anything that is not Claude Code, the tool is a command:

```sh
ragana --context "question"        # the block, on stdout
ragana --search "question" --json  # the raw result
```

There is no MCP server any more — the skill calls the binary, and one
protocol fewer has to be kept alive.

The APK is built **without Gradle**, right on the phone. `aapt2` and
`zipalign` exist only for x86-64, so they run through `qemu-x86_64`.

## Several knowledge bases

```sh
ragana --project work --add ~/work/specs   # creates it and remembers the choice
ragana --projects                          # what exists, and which one is current
ragana --rm-project work                   # with everything in it, after asking
```

Each project keeps its own database, documents, registry and search
history under `ragana/<project>/`.

## Checks

```sh
npm run check   # 372 tests + strict type checking + e2e
node test/eval.mjs --dir ~/Documents   # measuring search quality
```

Types come from JSDoc plus `tsc --checkJs` with `strict` and
`noUncheckedIndexedAccess`. No build step: the files load into the
WebView and the extension as they are.

## Not there yet

- **OCR in the web, the APK and the extension.** On the desktop
  recognition works (`tesseract`, verified on a scan: "Франшиза
  составляет 300 евро" character for character). In the browser the
  format is recognised and the need for OCR is stated honestly — instead
  of silently indexing an empty document.
- **A coherent generated answer.** Citations are what comes out today.
  Structuring through an LLM is implemented and covered by the
  validator, but not verified live: `minis-model-use` reports 0
  available models.
- **The model inside the APK.** For now it is fetched from a CDN on
  first launch.

## Language

The project is written in English: code, comments, documentation and
commit messages. The Russian text that remains is deliberate — it is the
test data and the measured OCR samples, which is what proves the
multilingual path works.

## Licence

MIT
