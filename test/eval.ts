// How good is the search, and what do the knobs do to it.
//
// 🔴 IT MEASURES THE SHIPPING PATH AND NOTHING ELSE. There used to be
// a `test/eval.mjs` that scored `core/engine.mjs` — an engine the
// program had stopped using — so its numbers described software
// nobody ran (CLAUDE.md records the deletion). This builds the same
// `Searcher` that `--search`, `--context` and the hook build, through
// the same `createCachedEmbedder`, over the same SQLite file. If that
// ever stops being true, the tool is worthless and should go the same
// way.
//
// 🔴 IT DOES NOT GO THROUGH `SearchSession`, and that is the one
// deliberate difference: the session widens every search to 50
// citations and writes a JSON log per query, which over a sweep of
// several hundred searches would be several hundred files dropped
// into somebody's search history. The ranking either side of that is
// identical.
//
// WHAT IT ANSWERS. Tuning retrieval is a trade and a single number
// hides it, so there are two halves:
//
//   recall     over LABELLED questions — R@1, R@3, R@5, MRR. Needs a
//              question file, because only the person who owns the
//              documents knows which file answers what.
//   precision  over JUNK — nonsense and plain commands, which must
//              return nothing an agent would be shown. Needs no
//              labelling at all, so it runs against any base today.
//
// The precision half is the one that matters most in this program:
// the hook attaches excerpts to EVERY prompt a developer types, so a
// search that answers "run the tests" with five citations is worse
// than one that misses an answer.
//
// Usage:
//   bun run test/eval.ts                      the junk half, default knobs
//   bun run test/eval.ts --sweep              every knob, both halves
//   bun run test/eval.ts --questions q.json   label your own base
//   bun run test/eval.ts --template > q.json  a starter file from the index

import { readFile } from 'node:fs/promises';
import { RagStore } from '../src/cli/store.ts';
import { createCachedEmbedder } from '../src/cli/embedder.ts';
import { Searcher, type SearchMode } from '../src/cli/search.ts';
import { baseDir, ensureWorkspace } from '../src/cli/workspace.ts';
import { resolveProject } from '../src/cli/projects.ts';
import { MIN_PROMPT_CHARS } from '../src/cli/commands.ts';

/** One labelled question: what to ask, and which files answer it. */
interface Labelled {
  q: string;
  /** Substrings of the chunk path. A hit counts if ANY of them match. */
  expect: string[];
  note?: string;
}

/**
 * Prompts that must come back empty.
 *
 * 🔴 TWO KINDS, AND THE SECOND IS THE INTERESTING ONE. Nonsense is
 * easy — no arm has anything to say about it. A plain INSTRUCTION is
 * not: "run the tests" is real language made of real corpus words, it
 * is what a developer types all day, and the hook sees every one of
 * them. Measured on a real base, "commit this and push the branch"
 * scored 0.0323 while a genuine question about code review scored
 * 0.0318 — the score cannot separate them, which is why the rule that
 * does is agreement between the two arms and not a threshold.
 */
const JUNK: string[] = [
  'квазимодокракозябра',
  'zzzqqq wobble frobnicate',
  'airspeed velocity of an unladen swallow',
  'запусти тесты',
  'run the tests',
  'commit this and push the branch',
  'ок',
  'yes do that',
  'fix the typo',
  'покажи diff',
];

interface Knobs {
  mode: SearchMode;
  expand: boolean;
  minScore: number;
  perFile: number;
  k: number;
}

const DEFAULTS: Knobs = {
  mode: 'hybrid', expand: true, minScore: 0.811, perFile: 1, k: 5,
};

/** What one setting scored. */
interface Score {
  knobs: Knobs;
  r1: number; r3: number; r5: number; mrr: number; asked: number;
  /** Junk prompts that produced a citation BOTH arms agreed on. */
  leaked: number;
  /** Junk prompts that produced any citation at all. */
  anyHit: number;
  /** Which junk leaked, and on what — a number alone cannot be tuned. */
  leaks: Array<{ q: string; path: string; score: number }>;
  /** Labelled questions whose file was nowhere in the top 5. */
  missed: string[];

  ms: number;
}

const pct = (n: number, of: number): string =>
  (of === 0 ? '  —  ' : `${String(Math.round((n / of) * 100)).padStart(3)}%`);

function parseArgs(argv: string[]) {
  const flag = (name: string): string | undefined => {
    const i = argv.indexOf(`--${name}`);
    return i >= 0 ? argv[i + 1] : undefined;
  };
  return {
    home: flag('home'),
    project: flag('project'),
    questions: flag('questions'),
    sweep: argv.includes('--sweep'),
    template: argv.includes('--template'),
  };
}

/**
 * The grid.
 *
 * Deliberately small. Every cell is a full pass over every question,
 * and the point is to see which knob MOVES the numbers — not to find
 * a global optimum of six dimensions on a sample of twenty questions,
 * which would be fitting noise.
 */
function grid(): Knobs[] {
  const out: Knobs[] = [];
  for (const mode of ['hybrid', 'vector', 'lexical'] as SearchMode[]) {
    out.push({ ...DEFAULTS, mode });
  }
  out.push({ ...DEFAULTS, expand: false });
  // 🔴 0.90 IS IN HERE BECAUSE OF WHAT IT SHOWS, not because anyone
  // should set it: on a 25 700-chunk base the hybrid row at 0.92 is
  // byte-identical to the lexical-only row, which is what "raise the
  // threshold" actually does once it bites — it switches the meaning
  // arm off. A grid that stopped at 0.87 showed the improvement and
  // hid its cause.
  for (const minScore of [0.75, 0.78, 0.811, 0.84, 0.87, 0.90]) {
    out.push({ ...DEFAULTS, minScore });
  }
  for (const perFile of [0, 1, 2]) out.push({ ...DEFAULTS, perFile });
  return out;
}

async function main(): Promise<number> {
  const args = parseArgs(process.argv.slice(2));
  // Through `baseDir`, like the command: `~/x` and a relative path
  // are the caller's words, and that is the one place they become one.
  const base = baseDir(args.home);
  const project = args.project ?? await resolveProject(base);
  const { layout } = await ensureWorkspace(base, project);

  const store = new RagStore(layout.dbFile, 384);
  if (store.chunkCount() === 0) {
    console.error(`nothing indexed in project "${project}" — run: ragana index`);
    return 3;
  }

  if (args.template) {
    await emitTemplate(store);
    return 0;
  }

  const labelled = await loadQuestions(args.questions);

  process.stderr.write(`project ${project} · ${store.chunkCount()} chunks · `);
  const t0 = Date.now();
  const embedder = await createCachedEmbedder(layout.dbFile);
  const searcher = new Searcher(store, embedder);
  searcher.setDocsDir(layout.docsDir);
  process.stderr.write(`index built in ${Date.now() - t0} ms\n`);
  if (labelled.length === 0) {
    process.stderr.write(
      'no labelled questions — only the junk half will run.\n'
      + '  bun run test/eval.ts --template > questions.json   to start one\n',
    );
  }

  const settings = args.sweep ? grid() : [DEFAULTS];
  const scores: Score[] = [];
  for (const knobs of settings) {
    process.stderr.write(`  ${label(knobs)} …`);
    scores.push(await run(searcher, labelled, knobs));
    process.stderr.write('\n');
  }

  report(scores, labelled.length, JUNK.filter((q) => q.length >= MIN_PROMPT_CHARS).length);
  store.close();
  return 0;
}

const label = (k: Knobs): string =>
  `${k.mode.padEnd(7)} expand=${k.expand ? 'on ' : 'off'} min=${k.minScore.toFixed(3)}`
  + ` file=${k.perFile || '∞'} k=${k.k}`;

async function run(searcher: Searcher, labelled: Labelled[], knobs: Knobs): Promise<Score> {
  const t0 = Date.now();
  let r1 = 0; let r3 = 0; let r5 = 0; let mrr = 0;
  const missed: string[] = [];
  const leaks: Score['leaks'] = [];

  for (const item of labelled) {
    const { citations } = await searcher.search(item.q, {
      k: Math.max(5, knobs.k), mode: knobs.mode, perFile: knobs.perFile,
      expand: knobs.expand, minScore: knobs.minScore,
    });
    const rank = citations.findIndex((c) =>
      item.expect.some((want) => c.chunk.path.includes(want)));
    if (rank === 0) r1 += 1;
    if (rank >= 0 && rank < 3) r3 += 1;
    if (rank >= 0 && rank < 5) r5 += 1;
    if (rank >= 0) mrr += 1 / (rank + 1);
    else missed.push(item.q);
  }

  let leaked = 0; let anyHit = 0;
  for (const q of JUNK) {
    // 🔴 THE HOOK NEVER SEARCHES A SHORT PROMPT, so neither does this:
    // "ок" leaks on a big base and cannot possibly reach anybody,
    // because `--hook` returns before embedding it. Counting it would
    // be the harness measuring a path the program does not have.
    if (q.length < MIN_PROMPT_CHARS) continue;
    const { citations } = await searcher.search(q, {
      k: knobs.k, mode: knobs.mode, perFile: knobs.perFile,
      expand: knobs.expand, minScore: knobs.minScore,
    });
    if (citations.length > 0) anyHit += 1;
    // 🔴 THE AGREEMENT RULE IS WHAT THE HOOK APPLIES, so it is what a
    // leak has to be measured against: `--context` injects only the
    // citations BOTH arms ranked. A lexical-only hit on "run the
    // tests" is noise the user never sees.
    const agreed = citations.find((c) => c.via === 'hybrid');
    if (agreed) {
      leaked += 1;
      leaks.push({ q, path: agreed.chunk.path, score: Number(agreed.score.toFixed(4)) });
    }
  }

  return {
    knobs, r1, r3, r5, mrr, asked: labelled.length,
    leaked, anyHit, leaks, missed, ms: Date.now() - t0,
  };
}

function report(scores: Score[], asked: number, junk: number): void {
  console.log('');
  console.log(`${'setting'.padEnd(40)}  ${'R@1'.padStart(5)} ${'R@3'.padStart(5)} ${'R@5'.padStart(5)}  ${'MRR'.padStart(5)}   leak  any`);
  console.log('─'.repeat(78));
  for (const s of scores) {
    console.log(
      `${label(s.knobs).padEnd(40)}  ${pct(s.r1, asked)} ${pct(s.r3, asked)} ${pct(s.r5, asked)}`
      + `  ${(asked ? s.mrr / asked : 0).toFixed(3)}`
      + `  ${String(s.leaked).padStart(2)}/${junk} ${String(s.anyHit).padStart(2)}/${junk}`,
    );
  }
  console.log('');
  console.log('R@n  a labelled question whose file is in the top n.');
  console.log('leak junk prompts that produced a citation BOTH arms agreed on —');
  console.log('     what the hook would have attached. This one must stay 0.');
  console.log('any  junk prompts that produced any citation at all. `--search`');
  console.log('     shows these, on purpose: there somebody asked.');

  // A count cannot be tuned; a name can.
  for (const s of scores) {
    if (s.leaks.length === 0 && s.missed.length === 0) continue;
    console.log('');
    console.log(label(s.knobs));
    for (const l of s.leaks) {
      console.log(`  leaked  ${JSON.stringify(l.q)} -> ${l.path}  ${l.score}`);
    }
    for (const m of s.missed) console.log(`  missed  ${JSON.stringify(m)}`);
  }
}

/**
 * A starter question file, built from what is actually indexed.
 *
 * Only the owner of the documents knows which file answers what, so
 * the tool cannot invent labels — but it can save the typing of the
 * paths, which is the tedious half.
 */
async function emitTemplate(store: RagStore): Promise<void> {
  const seen = new Set<string>();
  for (const row of store.loadChunks()) {
    seen.add(row.path);
    if (seen.size >= 40) break;
  }
  const items = [...seen].slice(0, 20).map((path) => ({
    q: '',
    expect: [path],
    note: 'ask something only this file answers, then delete this note',
  }));
  console.log(JSON.stringify(items, null, 2));
}

async function loadQuestions(file: string | undefined): Promise<Labelled[]> {
  if (!file) return [];
  const raw = await readFile(file, 'utf8');
  const parsed: unknown = JSON.parse(raw);
  if (!Array.isArray(parsed)) throw new Error(`${file}: expected an array`);
  return parsed.map((item, i) => {
    const o = item as Partial<Labelled>;
    if (!o.q || !Array.isArray(o.expect) || o.expect.length === 0) {
      throw new Error(`${file}: item ${i} needs a "q" and a non-empty "expect"`);
    }
    return { q: o.q, expect: o.expect, ...(o.note ? { note: o.note } : {}) };
  });
}

process.exit(await main());
