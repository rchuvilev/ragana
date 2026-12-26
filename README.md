<table>
  <tr>
    <td width="176" align="center">
      <img src="https://raw.githubusercontent.com/rchuvilev/ragana/main/src/assets/ragana.png"
           alt="ragana" width="160" height="160">
    </td>
    <td valign="middle">
      <p>🧙‍♀️&nbsp;<b>RAGana</b></p>
      <p>📁&nbsp;Local RAG over a folder of documents</p>
      <p>🛡️&nbsp;<i>Nothing leaves the machine.</i></p>
    </td>
  </tr>
</table>

# RAGana

**Point it at a folder. Ask questions. Get verbatim quotes with their source.**

```sh
npx ragana --add ~/Documents/contracts
npx ragana --index
npx ragana --search "what is the deductible"
```

No server to run, no API key, no vector database to operate, no embeddings
bill. Your documents never leave the machine.

---

## The problem it solves

Every RAG stack asks you to assemble it: pick a vector store, pick an
embedding model, write the chunker, wire the retriever, keep the index in
sync, then ship a service to hold it all. That is a week of work before the
first answer — and a permanent dependency on somebody's API.

RAGana is the opposite trade. One package, three runtime dependencies, and
the retrieval is already decided. You get a working knowledge base in about
a minute, and you own all of it.

| | RAGana | LangChain | ChromaDB | txtai |
|---|---|---|---|---|
| Direct dependencies | **3** | 22 | 31 | 267 |
| Runs without a server | **yes** | you write one | server or embedded | you write one |
| Works offline | **yes** | model-dependent | embedding-dependent | yes |
| Agent integration | **built in** | you write it | you write it | you write it |
| Code before first answer | **0 lines** | ~50 | ~30 | ~20 |

RAGana is not a framework to build a RAG system with. It is the RAG system,
finished, for the common case: *a folder of documents, searched well.*

---

## How it works

1. **Scan** — every file under the folder (and symlinked folders), by content
   hash. Unchanged files are never re-read.
2. **Extract** — text from PDF, DOCX, images and audio alike (below).
3. **Chunk** — ~900 characters with 150 of overlap, on paragraph boundaries.
4. **Embed** — `multilingual-e5-small`, quantised ONNX, on the CPU.
5. **Search** — hybrid: BM25 lexical + dense vectors, fused by reciprocal
   rank, with optional query expansion.
6. **Cite** — every answer carries the file, the page, or the timestamp.

The index is one SQLite file per project. There is nothing else to back up.

### Multimodal, without a cloud

| Source | How | Citation points to |
|---|---|---|
| Text, Markdown, code | direct | file + line |
| PDF | `pdftotext` layout mode | **file + page** |
| Scans, screenshots, images | Tesseract OCR | file + page |
| Audio, video | Whisper (local) | **file + timestamp** |

A citation always names the **original**, never the intermediate text: a
recording cites `standup.wav [8.1s–12.8s]`, so you can go and listen.

---

## Measured quality

A 71-document corpus with deliberate distractors (near-duplicate policy
revisions, a glossary, meeting notes), 38 literal questions:

| Retrieval | Recall@1 | MRR |
|---|---|---|
| **hybrid** (the only mode) | **97%** | **0.987** |
| vectors alone | 97% | 0.977 |
| keywords alone | 100% | 1.000 |

By source type, hybrid got **24/24 text, 4/4 PDF, 4/4 OCR, 6/6 audio** at
rank 1 — multimodal retrieval is not a demo path here.

**The honest part, and why there is only one mode.** On 20 *paraphrased*
questions that share no vocabulary with the documents, the same corpus gives
hybrid 50% / vectors 60% / **keywords 20%**. Keyword search collapses when
the words differ. Those single-arm numbers are why the choice was removed
rather than exposed: a mode that wins on literal questions and loses by 30
points on real ones is a setting that exists to be set wrong. Any RAG
benchmark reporting only literal questions is measuring its own test set.

Agreement between the two arms is also the junk filter: an excerpt only one
of them found is not returned at all, on every surface.

Junk prompts ("ship it", "run the tests") return **zero bytes** — measured
through the agent hook, not just claimed.

---

## What was measured and left out

Two standard RAG upgrades were implemented far enough to measure, then
dropped. The measurements are the reason, and they are here so nobody
re-derives them.

**Cross-encoder reranking.** `bge-reranker-base` (multilingual
XLM-RoBERTa, 266 MB int8) separates our worst case beautifully: on a
question this engine answers wrongly, the correct passage scored
**-0.047** and every wrong one **-10.0 to -10.2** — against 0.0328 vs
0.0291 from the current ranking. It is not shipped because of speed:
**~1.27 s per pair**, linearly (1 pair 897 ms, 20 pairs 25.4 s), on
WASM with one thread. Capping to `max_length=128` makes it *worse*
(2.6 s/pair). The whole hook costs 5 s today; reranking the top 10 would
cost 12.5 s. Worth revisiting with a native ONNX runtime or GPU.

**HyDE and contextual retrieval.** Both need a generative model — HyDE
to invent a hypothetical answer, contextual retrieval to write a prefix
for every chunk at index time. This stack has no LLM and adding one
would end "runs offline, no API key". The offline half of HyDE's idea —
expanding the query with vocabulary that co-occurs with it **in your
index** — ships instead, as pseudo-relevance feedback.

## Install

```sh
npm install -g ragana      # then: ragana
npm update -g ragana       # update
npx ragana                 # or never install at all
```

First run downloads the models once (~130 MB embedding, +77 MB speech,
+265 MB vision — only what you use) into `~/.ragana`.

---

## Five ways to use it

### 1. CLI — scripting and pipelines

```sh
ragana --add ~/docs              # link a folder; originals stay put
ragana --index                   # incremental: only what changed
ragana --search "refund window"  # citations in the terminal
ragana --search "refund window" --json | jq -r '.citations[].text'
ragana --status                  # what is indexed
```

Exit codes make it pipeline-safe: `0` ok · `2` bad usage · `3` empty index ·
`4` nothing found · `130` interrupted.

### 2. TUI — the five-step setup

```sh
ragana          # no flags: the interface starts
```

1. **🎯 Active project** — pick or create one.
2. **📁 Content → Add symlink** — point at your documents (Tab completes).
3. **🔄 (Re)Index** — Enter. Progress and ETA on screen; Esc stops safely.
4. **🔍 Search!** — type a question, Enter.
5. **🤖 Agents** or **🔌 MCP server** — wire it into your tools.

### 3. Prompt hook — context your agent never has to ask for

```sh
ragana --install claude
```

Every prompt you type in Claude Code is silently searched, and the relevant
excerpts are attached. **It also indexes new files first**, under a 6-second
budget, so a document dropped in a minute ago is citable on the next prompt.
Cost: +0.3–0.6 s per prompt on a 71-document base.

### 4. Skill and slash command — when the model decides

```sh
ragana --install claude     # hook + ragana-search skill
ragana --install command    # /ragana-search for Claude Code
ragana --install codex      # the same for Codex
ragana --uninstall          # all of it, both scopes
```

### 5. MCP server — any MCP client

```sh
ragana --mcp                # http://127.0.0.1:53901/mcp
ragana --mcp --port 8080
ragana --mcp --stop
```

Exposes one tool, `ragana_search`. JSON-RPC 2.0 over HTTP, **no SDK**: the
MCP SDK pulls 17 dependencies (express, hono, jose, an OAuth stack) and would
have been the largest thing in the package — `Bun.serve` already ships.

---

## Flags

| Flag | What |
|---|---|
| `--index` `--search` `--add` `--rm-link` | the knowledge base |
| `--project <name>` `--projects` `--rm-project` | separate bases |
| `--k <N>` `--min-score <N>` `--no-expand` | how much, how sure |
| `--media` `--asr tiny\|base\|small` `--lang rus+eng` | audio and OCR |
| `--json` | machine-readable, everywhere |
| `--mcp` `--port` `--stop` | the MCP server |
| `--hook` `--install` `--uninstall` | agent surfaces |
| `--home <path>` | keep projects somewhere else |

`ragana --help` is the full list; the TUI shows the same one under **CLI flags**.

---

## Stack

- **Runtime** — Bun. The package ships **as TypeScript sources**: no build
  step, no bundle, 199 KB on npm.
- **Dependencies** — three: `bun`, `ink`, `react`.
- **Embeddings** — `Xenova/multilingual-e5-small`, quantised ONNX, CPU-only,
  ~100 languages.
- **Speech** — Whisper (`tiny`/`base`/`small`), local.
- **Vision** — Tesseract OCR; Florence-2 for captions.
- **Store** — SQLite (`bun:sqlite`), WAL. One file per project.

### Cross-platform, honestly

Bun ships a single static binary per platform, and `--setup` fetches the one
it needs — so macOS, Linux and Windows run the *same* sources with no
compiler, no Python, no node-gyp. Native tools (`pdftotext`, `tesseract`,
`ffmpeg`) are **optional**: their absence degrades one format, never the
program. The sandbox this is developed in is musl/aarch64 Alpine, which is
where several portability assumptions went to die — BusyBox `tar` cannot
extract by directory prefix, and that bug shipped once.

---

## Why you would pick it

- **Minutes, not a sprint.** `--add`, `--index`, ask. No glue code.
- **Private by construction.** No network call at query time, ever.
- **Free to run.** No embedding API, no vector-store bill.
- **Citations you can check.** Page numbers and audio timestamps into the
  original file.
- **Agent-native.** Hook, skill, slash command and MCP server are shipped,
  not left as an exercise.
- **Small enough to read.** ~199 KB of sources; the retrieval is in
  `src/cli/search.ts`.

## Licence

MIT.
