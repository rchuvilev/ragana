#!/usr/bin/env node
// ragana — local RAG over a folder of documents.
//
//   ragana index --dir ./docs             index it (changes only)
//   ragana ask   --dir ./docs "question"  ask, with citations
//   ragana status --dir ./docs            what is in the index
//   ragana reset --dir ./docs             reset the index

import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { join, resolve, basename } from 'node:path';
import { Engine } from './core/engine.mjs';
import { scanDir, readDocument } from './node/fs-scan.mjs';
import { sourceLabel } from './core/cite.mjs';
import { VectorStore } from './core/vector.mjs';
import { entry } from './core/snapshot.mjs';

const C = {
  dim: (s) => `\x1b[2m${s}\x1b[0m`,
  b: (s) => `\x1b[1m${s}\x1b[0m`,
  g: (s) => `\x1b[32m${s}\x1b[0m`,
  y: (s) => `\x1b[33m${s}\x1b[0m`,
  r: (s) => `\x1b[31m${s}\x1b[0m`,
  c: (s) => `\x1b[36m${s}\x1b[0m`,
};

// Switch flags take NO value. Without this list
// `ask --dir X --json "question"` swallowed the question as the value
// of --json, and the command then complained about a missing question.
const BOOLEAN_FLAGS = new Set(['json', 'no-expand', 'help', 'quiet']);

/** @param {string[]} argv */
function parseArgs(argv) {
  const out = { _: /** @type {string[]} */ ([]), /** @type {Record<string,string|boolean>} */ flags: {} };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === undefined) continue;
    if (a.startsWith('--')) {
      const key = a.slice(2);
      const next = argv[i + 1];
      if (BOOLEAN_FLAGS.has(key)) {
        out.flags[key] = true;
      } else if (next !== undefined && !next.startsWith('--')) {
        out.flags[key] = next;
        i++;
      } else {
        out.flags[key] = true;
      }
    } else {
      out._.push(a);
    }
  }
  return out;
}

/** @param {string} dir */
const indexPath = (dir) => join(dir, '.ragana', 'index.json');

/**
 * Saving the index. Vectors are written as a plain array of numbers —
 * JSON cannot do Float32Array, and base64 would save space at the cost
 * of making a file unreadable that is useful to open by eye.
 * @param {string} dir
 * @param {Engine} engine
 */
async function save(dir, engine) {
  await mkdir(join(dir, '.ragana'), { recursive: true });
  const v = engine.vectors.serialize();
  const data = {
    version: 1,
    savedAt: Date.now(),
    files: [...engine.files.values()],
    chunks: [...engine.chunks.values()],
    sources: [...engine.sources.entries()],
    vectors: { dim: v.dim, size: v.size, ids: v.ids, data: Array.from(v.data) },
  };
  await writeFile(indexPath(dir), JSON.stringify(data), 'utf8');
}

/**
 * @param {string} dir
 * @param {Engine} engine
 * @returns {Promise<boolean>}
 */
async function load(dir, engine) {
  let raw;
  try {
    raw = await readFile(indexPath(dir), 'utf8');
  } catch {
    return false;
  }
  const data = JSON.parse(raw);
  for (const f of data.files ?? []) engine.files.set(f.path, f);
  for (const c of data.chunks ?? []) engine.chunks.set(c.id, c);
  for (const [p, t] of data.sources ?? []) engine.sources.set(p, t);
  if (data.vectors) {
    engine.vectors = VectorStore.deserialize({
      dim: data.vectors.dim,
      size: data.vectors.size,
      ids: data.vectors.ids,
      data: Float32Array.from(data.vectors.data),
    });
  }
  for (const c of engine.chunks.values()) engine.bm25.add(c.id, c.text);
  return true;
}

/**
 * The embedder is chosen by the model's availability. When it is
 * absent — an honest refusal with instructions, not a silent
 * degradation to a stub: a stub would produce plausible but meaningless
 * results.
 * @param {string} modelDir
 */
async function makeEmbedder(modelDir) {
  const { createEmbedder } = await import('./node/embedder.mjs');
  return createEmbedder(modelDir);
}

/** @param {number} ms */
const human = (ms) => (ms < 1000 ? `${Math.round(ms)} ms` : `${(ms / 1000).toFixed(1)} s`);

async function main() {
  const { _, flags } = parseArgs(process.argv.slice(2));
  const cmd = _[0];
  const dir = resolve(String(flags.dir ?? '.'));
  const modelDir = String(flags.model ?? join(process.cwd(), 'models/multilingual-e5-small'));

  if (!cmd || cmd === 'help' || flags.help) {
    console.log(`${C.b('ragana')} — local RAG over a folder of documents

  ${C.c('ragana index')}  --dir <folder>             index the changes
  ${C.c('ragana ask')}    --dir <folder> "question"  ask, with citations
  ${C.c('ragana status')} --dir <folder>             the index's state
  ${C.c('ragana reset')}  --dir <folder>             delete the index

${C.dim('Flags:')}
  --model <path>   the model directory (./models/multilingual-e5-small by default)
  --k <N>          how many citations to show (5 by default)
  --no-expand      do not expand the query with synonyms
  --mode <mode>    hybrid (default) | vector | lexical
  --json           machine-readable output`);
    return;
  }

  if (cmd === 'reset') {
    const { rm } = await import('node:fs/promises');
    await rm(join(dir, '.ragana'), { recursive: true, force: true });
    console.log(C.g('index deleted'));
    return;
  }

  if (cmd === 'status') {
    const engine = new Engine({ embedder: { dim: 384, embed: async () => [] } });
    const ok = await load(dir, engine);
    if (!ok) {
      console.log(C.y('there is no index — run: ragana index --dir ' + dir));
      return;
    }
    console.log(`${C.b('folder')}  ${dir}`);
    console.log(`${C.b('files')}   ${engine.fileCount}`);
    console.log(`${C.b('chunks')}  ${engine.chunkCount}`);
    const bytes = [...engine.files.values()].reduce((s, f) => s + f.size, 0);
    console.log(`${C.b('size')}    ${(bytes / 1048576).toFixed(2)} MB`);
    return;
  }

  if (cmd === 'index') {
    const t0 = performance.now();
    process.stdout.write('loading the model... ');
    const embedder = await makeEmbedder(modelDir);
    console.log(C.dim(human(performance.now() - t0)));

    const engine = new Engine({ embedder });
    await load(dir, engine);

    process.stdout.write('scanning... ');
    const { files, skipped } = await scanDir(dir, { prev: engine.files });
    console.log(`${files.size} files` + (skipped.length ? C.dim(`, skipped ${skipped.length}`) : ''));
    for (const s of skipped.slice(0, 5)) console.log(C.dim(`  ~ ${s.path}: ${s.why}`));

    let lastFile = '';
    const res = await engine.sync(files, (p) => readDocument(dir, p), (pr) => {
      if (pr.file && pr.file !== lastFile) {
        lastFile = pr.file;
        process.stdout.write(`\r${' '.repeat(70)}\r${C.dim('→ ' + basename(pr.file))}`);
      }
      if (pr.phase === 'embed') {
        process.stdout.write(`\r${' '.repeat(70)}\r${C.dim(`→ ${basename(pr.file ?? '')} ${pr.done}/${pr.total}`)}`);
      }
    });
    process.stdout.write(`\r${' '.repeat(70)}\r`);

    await save(dir, engine);
    console.log(C.g('done: ') + res.summary);
    console.log(C.dim(`chunks in the index: ${engine.chunkCount}, time ${human(performance.now() - t0)}`));
    return;
  }

  if (cmd === 'ask') {
    const question = _.slice(1).join(' ').trim();
    if (!question) {
      console.error(C.r('give a question: ragana ask --dir ./docs "how do I request leave"'));
      process.exitCode = 1;
      return;
    }
    const embedder = await makeEmbedder(modelDir);
    const engine = new Engine({ embedder });
    if (!(await load(dir, engine))) {
      console.error(C.r('there is no index — first run: ragana index --dir ' + dir));
      process.exitCode = 1;
      return;
    }

    const t0 = performance.now();
    const r = await engine.search(question, {
      k: Number(flags.k ?? 5),
      expand: flags['no-expand'] !== true,
      mode: /** @type {'hybrid'|'vector'|'lexical'} */ (String(flags.mode ?? 'hybrid')),
    });
    const took = performance.now() - t0;

    if (flags.json) {
      console.log(JSON.stringify({
        question, query: r.query, added: r.added, tookMs: Math.round(took),
        citations: r.citations.map((c) => ({
          text: c.chunk.text, path: c.chunk.path, page: c.chunk.page,
          start: c.chunk.start, end: c.chunk.end, score: c.score, via: c.via,
        })),
      }, null, 2));
      return;
    }

    if (r.added.length) console.log(C.dim(`+ ${r.added.join(' ')}`));
    if (r.citations.length === 0) {
      console.log(C.y('nothing found'));
      return;
    }
    console.log();
    r.citations.forEach((c, i) => {
      const via = c.via === 'hybrid' ? C.g('both') : c.via === 'lexical' ? C.y('words') : C.c('meaning');
      console.log(`${C.b(`[${i + 1}]`)} ${C.b(sourceLabel(c.chunk))}  ${C.dim(`${via} ${c.score.toFixed(4)}`)}`);
      console.log(`    ${c.chunk.text.replace(/\n/g, '\n    ')}`);
      console.log();
    });
    console.log(C.dim(`${r.citations.length} citations in ${human(took)}`));
    if (r.dropped.length) console.log(C.r(`dangling references: ${r.dropped.length} — reindex`));
    return;
  }

  console.error(C.r(`unknown command: ${cmd}`));
  process.exitCode = 1;
}

main().catch((e) => {
  console.error(C.r('error: ') + (e?.message ?? String(e)));
  process.exitCode = 1;
});
