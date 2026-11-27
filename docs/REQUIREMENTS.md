# Requirements

Source: the user's request of 2026-11-25. The goal is a **RAG tool that
plugs into any model's pipeline**: we give it a prompt, get a result,
add it to the prompt as context and pass it on to the working model
(Claude, Codex, a local one — it does not matter).

## Form of delivery

A single executable through `bun build --compile`.
Verified on this device: aarch64/musl, a 75 MB binary that accepts
arguments.

The platform is the **desktop**. The APK is postponed by the user's
decision.

## On-disk layout

Created on first run **next to the executable**:

```
<the binary's directory>/
└── ragana/
    ├── ragana-db.sqlite      the RAG database (vectors, chunks)
    ├── knowledgebase/        where the user puts documents
    ├── knowledgebase.json    the file registry for incremental indexing
    └── searches/             the search history
```

Spelling: `knowledgebase` is one word, an established term
(cf. `codebase`). The `knowledge-base` variant is also correct, but the
single word is shorter and matches the JSON file's name.

## Flags

| flag | action |
|---|---|
| `--index` | reindex the `knowledgebase` folder |
| `--search <prompt>` | RAG search |
| `--add <path>` | add an outside folder or file by link |
| `--open` | open the documents folder in the file manager |
| `--gui` | TUI mode |

When several flags are given, **only the first one is used**.
Launching with no flags (or by a double click) equals `--gui`.

### `--add` (the user's request of 2026-11-26)

A **symlink** is placed into `knowledgebase`, not a copy: there is
nowhere to copy an archive of tens of gigabytes, and an edit to the
original has to be picked up by reindexing — with a copy you would have
to compare two states.

The transcripts (`.md`) then land differently, and that is a consequence
of the rule "a transcript's path = the document's path + `.md`", not a
separate decision:

| what was added | where the transcript ends up |
|---|---|
| a folder | inside it, next to the original |
| a file | in `knowledgebase`, next to the link |

The documents folder is walked through the links (`scanDocs`), otherwise
what was added would be invisible to indexing. A target inside
`knowledgebase` is rejected: the document would enter the index twice,
under two paths.

`--status` shows the links and their targets, marking the broken ones.
The targets are read from disk (`readlink`) rather than stored in
`knowledgebase.json`: a recorded path could drift from reality, while
the registry's key stays the RELATIVE path — which is also the
document's identifier in the database (`chunk.path`), and that keeps the
workspace portable.

## The `knowledgebase.json` registry

```jsonc
{
  // paths matching the regexp are not indexed; "" excludes nothing
  "excludeFileRegex": "\\.(css|min\\.js)$|^drafts/",
  // files larger than this many megabytes are skipped; 0 means no limit
  "excludeFileMoreXMb": 1.5,
  "filesProcessed": {
    "relative/path/file.pdf": "<hash>"
  }
}
```

The file is created on first run **with the defaults already in place**
(`""` and `1.5`) so the rules are visible rather than merely documented.
The 1.5 MB threshold comes from an observation: a text file larger than
that is already a dump and not a document (a 3.7 MB styles.txt produced
4292 chunks and about forty minutes of embedding minified CSS).

A key in `filesProcessed` is a relative path, the value a hash. A file
is reindexed when:
- the key is absent from the registry (a new file), **or**
- the hash changed (the file was edited).

Keys that disappeared from disk → the chunks are removed from the
database. A file filtered out by a rule looks as if it had vanished, so
**the rule applies retroactively**: add an `excludeFileRegex` and
whatever already matched it leaves the database on the next `--index`.

The registry is saved **as the indexing goes** (no more than once a
second) rather than only at the end: otherwise an interruption halfway
would devalue all the work. `--reset` clears only `filesProcessed`, the
rules stay.

The old flat format `{ "path": "hash" }` reads as `filesProcessed`.

## The preparation stage: transcription into MD

For **every non-text** file a `.md` of the same name is created next to
it (refreshed when the original changes). Embedding and analysis work
**on that MD**, not on the original.

### Coordinates in the MD are mandatory

Without them a citation does not say where to look in the source.

| type | coordinate | tool | verified |
|---|---|---|---|
| PDF with a text layer | **page** | `pdftotext -layout` (the `\f` separator) | ✅ 2 pages, 4151 + 2508 chars |
| scanned PDF | **page** | `pdftoppm` → `tesseract` | ✅ 0 chars in the text layer → OCR → the text came back |
| images, scans | **page** (= the file/frame number) | `tesseract`, **66 languages** | ✅ "Франшиза составляет 300 евро" character for character; rus+eng+deu on one image |
| audio | **timecode** `[start, end]` | Whisper through Transformers.js | ✅ returns `chunks[].timestamp` |
| video | **timecode** | `ffmpeg` (the track) → Whisper | — |

The format of a chunk's heading in the MD: `## [p. N]` or
`## [MM:SS–MM:SS]`.

### The measured cost of ASR — the reason to make it optional

| model | loading | 3.74 s of audio |
|---|---|---|
| whisper-tiny | 24.3 s | 5.7 s |
| whisper-base | 23.2 s | 16.4 s (**x4.4 real time**) |

An hour of video is ~4.5 hours of transcription. So audio and video are
processed **only with explicit consent**, with a warning about the time;
`tiny` is the default. Tesseract, for comparison, takes fractions of a
second per page.

ASR is wired in as a replaceable module: should speed be needed,
`whisper.cpp` (55.5k stars) goes in instead of Transformers.js.

## The search history

On every `--search` a
`searches/<yyyy-mm-dd---hh-mm-ss---ms>.json` is written:

```jsonc
{
  "<prompt>": {
    "<file-path>": "<result>"
  }
}
```

The results are ranked and sorted. Needed for history and analysis.

## The TUI (`--gui`)

Buttons that launch **the binary itself as a child process** with the
right flag. The progress and the estimated time left are visible.

Why a child process and not the same one: indexing runs for minutes and
can be interrupted; a separate process gives honest progress, the
ability to stop it, and isolation of a parser crash from the interface.

**Esc stops the running command** (Ctrl+C does the same). Indexing stops
gracefully: it finishes the current embedding batch, writes the registry
and reports how many files out of how many were processed — what was
done stays in the index, the rest is picked up by the next `--index`.
Exit code 130.

## Use in a pipeline

```sh
ragana --search "return policy" --json | <processing> | claude -p "..."
```

Hence the requirement: `--search` has to produce machine-readable output
and a predictable exit code.

Exit codes: `0` success, `2` bad usage, `3` empty index, `4` nothing
found, `130` stopped by request.
