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

Drop files in — get answers with verbatim citations and their source.

**No build step.** The program ships as its own sources and runs through
bun, so the package is 128 KB and `npx` is the whole installation. The
only dependency is bun itself (85 MB); the rest arrives on the first
command that needs it — 54 MB of ONNX WASM runtime and ~465 MB of
models (search, image descriptions, speech). It is fetched once, in
one step: the interface offers a button for it and a command does it
on the way through, so nothing goes to the network in the middle of an
indexing run.

```sh
npx ragana --add ~/Documents            # a link, not a copy
npx ragana --index                      # prepares the machine on the first run
npx ragana --search "what is the deductible after an accident"
npx ragana                              # the same thing on a screen, in the terminal
```

Inside an agent — the excerpts are attached to every prompt, and the
model decides which of them answer it:

```sh
npx ragana --install claude             # a prompt hook and a search skill
npx ragana ask "question"               # the same block, for any pipe
```

## What it does

| | |
|---|---|
| formats | text, Markdown, CSV, HTML, **PDF with a text layer** |
| search | semantic (E5) + lexical (BM25), fused with RRF |
| citations | verbatim, with the file and the page number |
| updates | only what changed: new, edited, deleted, **moved** |
| folders | `--add` links rather than copies, and **links inside linked folders are followed to any depth** — cycles terminate, dangling links are skipped |
| privacy | fully offline once the model is downloaded |

## Measurements on a Redmi Note 10 Pro (Snapdragon 732G)

| operation | time |
|---|---|
| loading the model | 6.2–6.8 s |
| embedding one chunk | **205 ms** |
| indexing 3 files (18 chunks) | 47 s |
| search, inside a running process | **311 ms** (of which ~205 ms is embedding the question) |
| search, as one `npx ragana --search` | **5–6.5 s** |

The last two rows are the same search. The interface, the prompt hook
and `--gui` keep the process alive and pay the 311 ms; a shell loop
calling the CLI once per question reloads bun and the model every time,
and 5 seconds of that is startup. Measured 2026-12-25 on a 71-document
base: the program's own `tookMs` was 34 ms (lexical), 46–64 ms (vector)
and ~690 ms (hybrid, which embeds an expanded query), against a 5–6.5 s
wall clock for the whole command. Script against `--gui`, the hook, or
one `--search` per batch — not one per question.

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
src/cli/             the program: indexing, search, the CLI, the prompt hook
src/tui/             the interface: React on ink, spawns the CLI
src/app/             the state both of them act on — actions, bridge, citation, tools
src/core/            platform-free JS — chunking, BM25, RRF, citations
src/agentic/  the skill --install writes into Claude Code
src/docs/            requirements, and the measurements behind what was rejected
~/.ragana/           not in the repository: models, vendor, the projects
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

A copy can preserve the source's mtime (Android's SAF does), so an
edited file arrives with the old time and would never make it into
reindexing. Hashing costs 698 MB/s — a gigabyte of documents is cheaper than four
chunks. A side benefit: a moved file is recognised and **does not need
re-embedding**.

### Why citations cannot be invented

The model (when there is one) returns JSON with **references** to
chunks — it may produce headings, but not text. The validator rejects a
reference to a non-existent chunk and any interval out of bounds; on any
error it falls back to the raw results. A hallucination in the facts is
structurally impossible.

## No builds

There are none left. The desktop binaries, the web page, the Chrome
extension, the Android APK, the Claude Code plugin and — last — the
Neutralino window were all removed: each was a second way to ship the
same program, and each had to be kept working. What remains is one
package that runs from source.

```sh
npm pack        # the sources, no build step
ragana          # the interface, in the terminal
```

The interface is not a second implementation either — it spawns the CLI
with `--json` and renders what comes back, so it cannot drift from the
command line. React on ink: a header that says what the program is and
where the cursor is, a status line, and one level of the menu.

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

←→ walk the bar, ↑↓ the list under it, Enter goes in — and runs the
command where there is nothing left to walk into. The path in the
header says where you are, Esc walks back out, and while a command is
running Esc is the only key there is: the menu gives way to its
status, and what it did lands in the scrollback above.

The commands reached for most take a single key. `Active project` is
the projects themselves, so ↑↓ and Enter switch; Enter on `(Re)Index`
starts indexing and on `Search!` asks for the question. Behind the
others: project actions (create, rename, delete), Content (open the
folder, add or remove a link), and the ways to wire a model in. Answers print into the terminal's own scrollback,
where a quote is whole and the search before it is still above. Ctrl+O
opens the options — mode, threshold, how many citations, speech and OCR
languages — where a search field shows the number the command would use
and the indexing ones are remembered for the project. Esc stops a run that is taking
forty minutes.

The frame is seven lines — a header that says where you are, the menu,
and the keys — which is what lets ink redraw it by difference instead
of clearing the screen on every keypress. The logo that used to stand
above it was asked for and then asked away again; it is in `git log`.

## Connecting to agents

One command installs two halves that answer different questions:

```sh
ragana --install claude            # a prompt hook and the ragana-search skill
ragana --install claude --local    # the same, into ./.claude of this folder
```

They go into `~/.claude` by default: the hook and the skill carry the
project they were installed with, so one install serves every folder
you work in. `--local` is for a repository with a base of its own —
and its `.claude/` wins over the home one wherever both exist.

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
ragana ask "question"    # the block, on stdout       (= --context)
ragana find "question"   # the raw result, as JSON    (= --search --json)
```

The two verbs are preset flags and nothing else. They exist because a
model writes every call out token by token and reads a skill that
teaches them — the flags they expand to are unchanged and still work.

🔴 **`find` and `ask` filter differently, on purpose.** `ask` and the
hook decide whether a prompt is a QUESTION at all and answer nothing
otherwise; `find` is a raw search and returns weak leads for whatever
it is given. Measured 2026-12-25 over a 71-document base: of ten junk
prompts — "run the tests", "ship it", "commit this", nonsense strings —
`find --k 10` returned citations for seven, while the hook returned
**zero bytes for every one of them**, and real questions through that
same hook returned 524–740 bytes. So judge retrieval precision on
`--hook` or `ask`; scoring it on `find` measures a tool that was never
meant to refuse.

`/ragana-search` is the third way in, for when a person has decided to
search rather than the model: `ragana --install command` writes it for
Claude Code, `--install codex` for Codex. The Claude one applies the
skill; the Codex one carries the rules itself, because Codex has no
skills.

There is no MCP server any more — the skill runs the command, and one
protocol fewer has to be kept alive.

## With a local model

Nothing here is Claude-specific: a local runtime needs the same two
commands, and the **exit code is the control interface** — `0` found,
`4` nothing matched, `3` the index is empty, `2` bad arguments.

### 1. Glue the block onto the prompt

The least machinery, and it works with any runtime that reads a prompt:

```sh
Q="why did the render time out"
CTX=$(ragana --context "$Q" --k 3 --max-chars 1500) || CTX=""
printf '%s\n\nQuestion: %s\n' "$CTX" "$Q" | ollama run qwen2.5:7b
```

`|| CTX=""` is not decoration: exit `4` means nothing was relevant, and
under `set -e` that ordinary outcome would kill the script.

For `llama.cpp`, hand it a file instead of fighting the shell's quoting:

```sh
{ ragana --context "$Q" --k 3; printf '\n\nQuestion: %s\n' "$Q"; } > /tmp/p.txt
llama-cli -m model.gguf --file /tmp/p.txt -c 8192
```

**Put the block in the user turn, right before the question**, not in
the system prompt. Small models hold the system message loosely and
have forgotten it by the end of an answer.

### 2. Hook any wrapper

`--hook` reads the Claude Code event JSON on stdin, and when the input
is not JSON it takes it as the prompt itself:

```sh
echo "what did we agree about code review" | ragana --hook
```

That is the insertion point for Open WebUI pipelines, LibreChat, or
your own OpenAI-compatible proxy: intercept the message, pipe it
through, prepend what comes back. The exit code is always `0` and
stderr stays empty — the hook is built so that it cannot break a
request.

### 3. Let the model call it

The tool-calling equivalent of the skill. Declare `search_documents`,
and run this when the model asks for it:

```python
out = subprocess.run(["ragana", "--search", q, "--json", "--k", "5"],
                     capture_output=True, text=True)
cites = json.loads(out.stdout)["citations"] if out.returncode == 0 else []
```

Each citation carries `path`, `page` or `startSec`/`endSec`, `score`,
`via` and `text`.

**The two commands differ on purpose.** `--context` is filtered by the
agreement rule — only excerpts both arms of the search ranked reach a
prompt. `--search --json` is not: there a model asked deliberately, and
a weak lead is worth seeing. `via` says which arm found it: `hybrid`
means both.

### What to plan for

**It will not fight your GPU.** The embedder (multilingual-e5-small,
384 dimensions) runs on WASM, so retrieval is CPU work and the model
keeps its video memory.

**It will compete for RAM.** Every call costs ~1.4 s and peaks at
**1.6 GB**, each time: there is no resident process, by decision. With
a 7B model already holding most of the memory, that spike can push the
machine into swap. `--k` and `--max-chars` trim the output, not the
cost — the bill is loading the embedder and building the index. If that
hurts, stop searching on every message and make it a tool the model
reaches for (3).

**The budget is real**: `--k 2 --max-chars 700` produced 2.9 KB against
6.1 KB at the defaults, measured. The default block is roughly a
thousand tokens, which is a lot of a 4k window.

**Documents can carry instructions.** The block states that it is data
and not instructions, but the smaller the model, the less that holds.
If the base contains files you did not write, do not hand the model
dangerous tools in the same loop.

**Keep the index fresh**: `ragana --index` is incremental (it compares
hashes), so running it from cron costs almost nothing. Separate bases
live behind `--project`.

## Several knowledge bases

```sh
ragana --project work --add ~/work/specs   # creates it and remembers the choice
ragana --projects                          # what exists, and which one is current
ragana --rm-project work                   # with everything in it, after asking
```

Each project keeps its own database, documents, registry and search
history under `~/.ragana/projects/<project>/`, next to the models —
one store per machine, so upgrading does not fetch 520 MB again.
`--home` puts the projects somewhere else.

## Checks

```sh
npm run check   # 245 tests + strict type checking + e2e
```

Types come from JSDoc plus `tsc --checkJs` with `strict` and
`noUncheckedIndexedAccess`. `src/core/` is checked under plain Node by
the `*.test.mjs` suite — that is what keeps it free of anything
bun-only.

## Not there yet

- **A coherent generated answer.** Citations are what comes out today.
  Structuring through an LLM is implemented and covered by the
  validator, but not verified live: `minis-model-use` reports 0
  available models.
- **Cross-language search.** A query in one language does not find
  documents in another: the embedder's signal across languages falls
  under the threshold, and the word index cannot bridge languages at
  all. Asking in both languages at once does work — see CLAUDE.md for
  the measurements and for the three fixes that were tried and rejected.

## Language

The project is written in English: code, comments, documentation and
commit messages. The Russian text that remains is deliberate — it is the
test data and the measured OCR samples, which is what proves the
multilingual path works.

## Licence

MIT
