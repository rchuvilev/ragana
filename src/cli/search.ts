// RAG search over the database.
//
// Its main purpose is to feed context into a pipeline for any model, so
// the result has to be machine-readable and carry coordinates: a model
// that receives a citation without a page cannot refer to it, and the
// user cannot verify it.

import { VectorStore } from '../core/vector.mjs';
import { BM25, stem, analyze } from '../core/lexical.mjs';
import { rrf, expandQuery, asQuery, splitQuestions } from '../core/fusion.mjs';
import { link, mergeAdjacent, dropped } from '../core/cite.mjs';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { RagStore } from './store.ts';
import type { Chunk, Citation, Embedder } from './types.ts';

export type SearchMode = 'hybrid' | 'vector' | 'lexical';

/**
 * The cosine floor, exported because the interface SHOWS it.
 *
 * The measurement that chose it is at the `minScore` parameter below,
 * where it is applied; this is the same number under a name, so that
 * nothing else has to write `0.811` of its own.
 */
export const DEFAULT_MIN_SCORE = 0.811;

/**
 * How many citations a search returns when nobody said.
 *
 * TEN. It was five, which came from the block the hook injects —
 * where the real ceiling is `maxChars`, so five was never the binding
 * limit there. What five did bind was the LIST a person reads, and
 * with `perFile: 1` every slot is a different document: five slots
 * are five documents, which on a base of twenty-five thousand chunks
 * is a narrow window on a question that touches several files.
 *
 * It costs nothing to widen. The search already ranks
 * `max(k, LOG_CITATIONS)` — fifty — for the log, so the extra five
 * are sliced out of a list that was computed either way. The agent
 * block follows `k` and is still cut by `maxChars`, so what a model
 * receives grows only until those 4000 characters are used.
 *
 * 🔴 HERE AND NOWHERE ELSE: `kOf` reads it for --search, --context
 * and --hook, the panel SHOWS it through `--status --json`, and the
 * fallback below is the same binding. Three fives in three files was
 * the state this replaced.
 */
export const DEFAULT_K = 10;

/**
 * How often to let the collector run while the index is being built.
 * A multiple of the progress step, so one check serves both.
 */
const GC_EVERY = 2000;

export interface SearchOptions {
  k?: number;
  pool?: number;
  expand?: boolean;
  merge?: boolean;
  mode?: SearchMode;
  /**
   * Lower bound on cosine similarity. Below it we consider nothing found.
   *
   * 🔴 WITHOUT THIS THRESHOLD vector search ALWAYS returns something:
   * a "nearest" item exists even for nonsense. The e2e caught it with
   * the query "квазимодокракозябра" — three citations and exit code 0,
   * i.e. the pipeline considered the search successful and fed the
   * model garbage.
   */
  minScore?: number;
  /**
   * At most this many chunks from any one document.
   *
   * 🔴 THE RANKING IS PER CHUNK AND THE READER WANTS DOCUMENTS.
   * Measured on a base of 25 513 chunks, "Render tests (e2e)" at
   * k=20 returned 11 distinct files — one of them six times, another
   * three. At the default k=5 that is three documents' worth of
   * answer in five slots, and the one somebody was looking for sits
   * under the repeats of the one they were not.
   *
   * ONE by default, measured on that base. "Render tests (e2e)" went
   * from 4 distinct files in five slots to 5, and "render test engine
   * plan" from 3 to 5 — and the document somebody was actually
   * looking for, the ticket's own `index.md`, appeared for the first
   * time. Five sources are worth more to a reader, and to a model
   * being handed context, than five passages of two.
   *
   * ⚠️ It costs agreement: three `hybrid` citations of ONE file
   * become one, so the hook injects one excerpt where it injected
   * three of the same document. That is the trade, and it is the
   * right way round — but it is why this is a number and not a
   * boolean. `0` is no cap, which is what it was before.
   */
  perFile?: number;
  /** Called before the query is embedded — the last slow step. */
  onProgress?: () => void;
}

export interface SearchResult {
  prompt: string;
  /** The final query (the first sub-query — kept for compatibility). */
  query: string;
  /** All sub-queries: a compound question is split into parts. */
  queries: string[];
  added: string[];
  citations: Citation[];
  dropped: string[];
  tookMs: number;
}

/**
 * The search index, assembled from the database.
 *
 * It is built in memory on every run: 5000 chunks are 7.7 MB of
 * vectors, and loading them is cheaper than keeping a consistent index
 * on disk. Verified by measurement: a brute-force search over 50,000
 * chunks takes 47 ms against 205 ms to embed a single query.
 */
export class Searcher {
  private vectors: VectorStore;
  private bm25: BM25;
  private byId = new Map<string, Chunk>();

  /** The documents root — needed to restore the text of merged citations. */
  private docsDir: string | null = null;

  setDocsDir(dir: string): void {
    this.docsDir = dir;
  }

  /**
   * @param onProgress called while the in-memory index is built
   *
   * 🔴 MEASURED ON A REAL BASE (20,510 chunks): reading them out of
   * SQLite takes 305 ms and building the index 1028 ms, against 28 ms
   * for the search itself. That is where a search spends its time, and
   * that is the only phase a progress bar can honestly fill — so the
   * count comes from here rather than being guessed by the caller.
   */
  constructor(
    private store: RagStore,
    private embedder: Embedder,
    onProgress?: (done: number, total: number) => void,
  ) {
    this.vectors = new VectorStore(embedder.dim);
    this.bm25 = new BM25();

    const rows = store.loadChunks();
    // Every 500th chunk, not every one: on twenty thousand chunks a
    // report per chunk costs more than the work it reports on.
    const step = 500;
    let i = 0;
    for (const row of rows) {
      const { vec, ...chunk } = row;
      this.byId.set(chunk.id, chunk as Chunk);
      // 🔴 THE HEADING GOES TO THIS ARM ONLY. Measured on 21 416
      // chunks: prefixing the EMBEDDED text lowered the cosine in 4
      // cases of 5 (E5 mean-pools, the prefix dilutes), while the same
      // words in BM25 moved targets that were not found at all to rank
      // 1-12 — and left a control group byte-identical, ranks included.
      this.bm25.add(chunk.id, lexicalText(chunk));
      if (vec && vec.length === embedder.dim) this.vectors.add(chunk.id, vec);
      if (++i % step === 0) {
        onProgress?.(i, rows.length);
        // 🔴 A COLLECTION EVERY FEW THOUSAND CHUNKS, measured, not
        // superstition. Tokenising twenty thousand chunks produces
        // millions of short-lived strings, and by this point the model
        // already holds ~1 GB live — which raises JSC's collection
        // threshold, so the garbage simply accumulates. Peak RSS for
        // one search, same work either way:
        //   no collection       2173 MB   index built in 820 ms
        //   every 2000 chunks   1710 MB   index built in 876 ms
        // Half a gigabyte for seven per cent of the build. The
        // non-blocking form is deliberate: Bun.gc(true) costs several
        // times more time for no further gain here.
        if (i % GC_EVERY === 0) Bun.gc(false);
      }
    }
    onProgress?.(rows.length, rows.length);
  }

  get chunkCount(): number {
    return this.byId.size;
  }

  get vectorCount(): number {
    return this.vectors.size;
  }

  async search(prompt: string, opts: SearchOptions = {}): Promise<SearchResult> {
    const {
      k = DEFAULT_K, pool = 20, expand = true, merge = true, mode = 'hybrid', onProgress,
      perFile = 1,
      // 🔴 THE THRESHOLD WAS CHOSEN BY MEASUREMENT, not by eye. E5
      // reports HIGH similarities even for nonsense — that is a
      // property of the model, not a bug. Measured on 5 meaningful and
      // 5 nonsense queries:
      //   meaningful  0.825 … 0.885  (minimum 0.825)
      //   nonsense    0.769 … 0.796  (maximum 0.796)
      // The gap is only 0.028, its middle is 0.811.
      //
      // ⚠️ The gap is NARROW, and on another corpus the boundaries will
      // move. That is why the threshold is a parameter: --min-score
      // lets you shift it without rebuilding. A hard constant here
      // would be a trap.
      minScore = DEFAULT_MIN_SCORE,
    } = opts;
    const t0 = Date.now();

    // 🔴 A COMPOUND QUESTION IS SPLIT INTO PARTS.
    // "What is the deductible and when do I pay" is two different
    // questions, and a single embedding of such a query lands IN
    // BETWEEN the topics, hitting neither. Each part is searched
    // separately and the results are fused by one RRF — the user gets
    // a single list.
    const parts = splitQuestions(prompt);

    const queries: string[] = [];
    const added: string[] = [];
    /** Hit lists from every sub-query — the input for the shared fusion. */
    const lists: Array<Array<{ index: number; id: string; score: number }>> = [];
    // Which arm produced each list, in the same order. 🔴 It cannot be
    // deduced from the position: there are two lists PER SUB-QUESTION
    // and --mode drops one arm entirely, which made a pure vector
    // search report every citation as "words only".
    const kinds: Array<'lexical' | 'vector'> = [];

    for (const part of parts) {
      // The vocabulary comes from the index, not from a dictionary of
      // one domain — see `relatedTerms`. One extra BM25 pass, and it
      // yields nothing for a question that matches nothing.
      const exp = expand
        ? expandQuery(part, stem, { vocabulary: relatedTerms(this.bm25, part) })
        : { query: part, added: [] as string[] };

      queries.push(exp.query);
      for (const a of exp.added) if (!added.includes(a)) added.push(a);

      if (mode !== 'vector') {
        lists.push(this.bm25.search(exp.query, pool));
        kinds.push('lexical');
      }
      if (mode !== 'lexical' && this.vectors.size > 0) {
        onProgress?.();
        const [qv] = await this.embedder.embed([asQuery(exp.query)]);
        if (qv) {
          // We cut by ABSOLUTE similarity before fusion: RRF works on
          // ranks, and after it the difference between 0.87 and 0.69 is
          // no longer visible.
          lists.push(this.vectors.search(qv, pool)
            .filter((h) => h.score >= minScore));
          kinds.push('vector');
        }
      }
    }

    // One RRF over all lists at once: a chunk found by several
    // sub-queries rises — and rightly so, it answers a larger part of
    // the original question.
    //
    // 🔴 THE ARMS COUNT THE SAME, AND TILTING THEM WAS MEASURED WORSE.
    // "Make meaning dominant" is sound on its face, and `rrf` used to
    // take weights for it. On 25 513 chunks of developer notes a
    // vector weight of 1.5 lost the answer to both test queries —
    // "Render tests (e2e)" traded three ticket documents for a
    // ci-check.py and a PNG — because BM25 is what ties a query to the
    // document NAMED that, while the embedder generalises to "things
    // about testing". Junk leakage did not move (2/4 at every weight),
    // and it saturates above 1.5: the knob only re-ordered two lists.
    const fused = rrf(lists, { limit: Math.max(k * 3, pool) });
    const lost = dropped(fused, this.byId);
    // 🔴 LINK WIDE, THEN MERGE, THEN CAP, THEN CUT — in that order,
    // and every step of it is load-bearing.
    //   wide   the cap can only give a slot to the next DOCUMENT if
    //          the next document was linked in the first place;
    //          linking `k` and then dropping repeats answers with
    //          fewer citations than were asked for.
    //   merge  before the cap, so neighbouring chunks of one file
    //          become ONE longer quote (+32 % characters, measured)
    //          and spend one of its slots instead of two.
    //   cap    after it, or a cap of one would mean mergeAdjacent can
    //          never fire again — there would be nothing adjacent
    //          left to merge.
    const linked = link(fused, this.byId, { limit: fused.length, kinds });
    let cites = capPerFile(merge ? mergeAdjacent(linked) : linked, perFile).slice(0, k);

    // mergeAdjacent CLEARS text: a merged chunk is described only by
    // the interval [start, end), and the text is restored from the
    // source. Without this step the first citation came back EMPTY
    // (visible in --json).
    if (merge) cites = await this.rehydrate(cites);

    return {
      prompt,
      query: queries[0] ?? prompt,
      queries,
      added,
      citations: cites as Citation[],
      dropped: lost,
      tookMs: Date.now() - t0,
    };
  }

  /**
   * Gives merged citations their text back.
   *
   * The source is the MD transcript (or the file itself when it is
   * text): start/end are recorded in its coordinate system. When the
   * file is unavailable we assemble the text from the surviving chunks
   * so the citation is not lost.
   */
  private async rehydrate(cites: Citation[]): Promise<Citation[]> {
    const cache = new Map<string, string | null>();

    const sourceText = async (rel: string): Promise<string | null> => {
      if (cache.has(rel)) return cache.get(rel)!;
      let text: string | null = null;
      if (this.docsDir) {
        for (const candidate of [`${rel}.md`, rel]) {
          try {
            text = await readFile(join(this.docsDir, candidate), 'utf8');
            break;
          } catch { /* try the next one */ }
        }
      }
      cache.set(rel, text);
      return text;
    };

    const out: Citation[] = [];
    for (const c of cites) {
      if (c.chunk.text.length > 0) {
        out.push(c);
        continue;
      }
      const src = await sourceText(c.chunk.path);
      const text = src
        ? src.slice(c.chunk.start, c.chunk.end)
            .replace(/^#{1,6} \[[^\]]*\]\s*$/gm, '')
            .replace(/\n{3,}/g, '\n\n')
            .trim()
        : this.fromChunks(c);
      if (text.length > 0) out.push({ ...c, chunk: { ...c.chunk, text } });
    }
    return out;
  }

  /** Fallback: glue the text from the chunks that fall inside the interval. */
  private fromChunks(c: Citation): string {
    const parts: string[] = [];
    for (const chunk of this.byId.values()) {
      if (chunk.path !== c.chunk.path) continue;
      if (chunk.start >= c.chunk.start && chunk.end <= c.chunk.end) {
        parts.push(chunk.text);
      }
    }
    return parts.join('\n\n').trim();
  }
}

/**
 * At most `n` citations from any one document, order preserved.
 *
 * `n <= 0` is no cap. Nothing is re-ranked: the best chunks of a
 * document keep their places and only its surplus is dropped, so the
 * list below them shifts up by exactly what was removed.
 */
export function capPerFile<T extends { chunk: { path: string } }>(
  cites: T[], n: number,
): T[] {
  if (n <= 0) return cites;
  const seen = new Map<string, number>();
  const out: T[] = [];
  for (const c of cites) {
    const used = seen.get(c.chunk.path) ?? 0;
    if (used >= n) continue;
    seen.set(c.chunk.path, used + 1);
    out.push(c);
  }
  return out;
}

/** Human-readable source label with its coordinate. */
/**
 * The text the LEXICAL arm indexes for a chunk: file name, heading, body.
 *
 * 🔴 THE FILE NAME IS SIGNAL THE RANKING USED TO THROW AWAY. Measured on
 * the agent corpus over every agreed citation: the expected documents'
 * names overlap the query by mean 0.113 (max 0.800, non-zero for 5), the
 * wrong ones by mean 0.007 (max 0.250, non-zero for 1). The case that
 * exposed it — "как настраивали CNAME для домена Obscura" ranking
 * `Настройка CNAME для Obscura.md` second, tied at 0.0325 with a file
 * sharing nothing with the query, the tie settled by sort order.
 *
 * Why this is worth doing at all: of the 7 questions that miss rank 1,
 * FIVE are ranking problems (the right document is already at position
 * 2-5) and only two are recall problems. Reordering what was found is
 * where the remaining quality is.
 *
 * ⚠️ NOT in the embedded text. Measured earlier for headings on 21 416
 * chunks: prefixing the EMBEDDED text lowered the cosine in 4 cases of
 * 5, because E5 mean-pools and a prefix dilutes the vector.
 *
 * Only the base name: folders are shared by every chunk beneath them, so
 * they add a term the whole corpus has — no information, and BM25 length
 * normalisation pays for it on every chunk.
 */
export function lexicalText(
  chunk: { path: string; heading?: string | null; text: string },
): string {
  const base = chunk.path.split('/').pop() ?? '';
  // Drop the extension, and treat separators as word boundaries so
  // "deploy-guide.md" becomes words rather than one unmatchable token.
  const name = base.replace(/\.[^.]+$/, '').replace(/[_\-.]+/g, ' ').trim();
  return [name, chunk.heading, chunk.text].filter(Boolean).join('\n');
}

export function sourceOf(chunk: Chunk): string {
  const name = chunk.path;
  if (chunk.label) return `${name} (${chunk.label})`;
  if (chunk.page !== undefined) return `${name} (p. ${chunk.page})`;
  return name;
}

/**
 * Terms the INDEX says belong with this question.
 *
 * 🔴 WHY THIS EXISTS. `EXPANSIONS` in core/fusion.mjs is 11 hand-written
 * rules, every one about insurance or HR. They lifted MRR from 0.77 to
 * 0.94 on the corpus they were tuned on and fire on nothing else:
 * measured across 81 files of engineering chat history, not one rule
 * ever matched and every search reported `added: []`.
 *
 * This is the offline stand-in for HyDE. HyDE asks an LLM for a
 * hypothetical ANSWER and embeds that, which helps because an answer
 * shares vocabulary with the document rather than with the question.
 * There is no LLM in this stack and adding one would end "runs offline,
 * no API key" — so the vocabulary is taken from the documents the
 * question ALREADY matches, which is classical pseudo-relevance
 * feedback and costs one extra BM25 pass.
 *
 * 🔴 IT MUST RETURN NOTHING FOR A QUESTION THAT MATCHES NOTHING.
 * Feedback on junk would invent terms and make the junk problem worse,
 * which is the opposite of what this is for.
 */
export function relatedTerms(
  bm25: BM25, query: string, topDocs = 3, limit = 4,
): string[] {
  if (bm25.size === 0) return [];

  const qTerms = new Set(analyze(query));
  // 🔴 FEEDBACK MUST NOT RUN ON A QUESTION THE INDEX DOES NOT KNOW.
  // BM25 always returns something, so junk got expanded too, and the
  // better the terms became the worse that got: filtering digits lifted
  // R@1 65%->70% but dropped junk silence 70%->30%.
  //
  // Two sharper-looking signals were measured and REJECTED. Score per
  // query term: junk "рецепт борща" scored 3.62, above four of six real
  // questions (2.61-3.40) — worse separation than the raw score. Term
  // coverage of the top document: the same junk reached 0.75 against
  // real questions at 0.50 — overlapping. What does separate, and
  // transfers across corpora because it is a ratio, is how much of the
  // question is in the vocabulary at all: real 0.78-1.00, junk
  // 0.25-0.75 here, and 1.00 vs 0.25 on a 30-document corpus where the
  // raw scores differ by three orders of magnitude.
  if (vocabularyShare(bm25, qTerms) < MIN_VOCABULARY_SHARE) return [];

  const hits = bm25.search(query, topDocs);
  if (hits.length === 0) return [];

  /** How many of the top documents each term appears in. */
  const df = new Map<string, number>();
  const picked = new Set(hits.map((h) => h.index));
  // Agreement among the top documents is the whole signal. Below two,
  // every word of every top document qualifies.
  const minAgreement = Math.min(2, picked.size);

  for (const [term, p] of (bm25 as unknown as {
    postings: Map<string, { docs: number[]; freqs: number[] }>;
  }).postings) {
    if (qTerms.has(term)) continue;
    if (!informative(term)) continue;
    // A term that is everywhere in the corpus carries no information;
    // one that is in most of the TOP documents and rare overall does.
    if (p.docs.length > bm25.size * 0.5) continue;
    let n = 0;
    for (const d of p.docs) if (picked.has(d)) n += 1;
    if (n >= minAgreement) df.set(term, n);
  }

  return [...df.entries()]
    // 🔴 THE TIE-BREAK USED TO BE ALPHABETICAL, AND THAT IS HOW DIGITS
    // WON. With `n > 0` thousands of terms tied at n=1, so sorting by
    // name put "2","4","5" at the front of every expansion. Rarer
    // terms are the informative ones, so break ties by corpus
    // frequency instead, and keep the name only to stay deterministic.
    .sort((a, b) => b[1] - a[1]
      || docFreq(bm25, a[0]) - docFreq(bm25, b[0])
      || a[0].localeCompare(b[0]))
    .slice(0, limit)
    .map(([t]) => t);
}

/**
 * How much of a question this index has words for.
 *
 * 🔴 CHOSEN BY SWEEPING IT, NOT BY EYE. On the agent corpus (3292
 * chunks, 8 real questions, 10 junk):
 *
 *   threshold   real expanded   junk expanded
 *   0.65            8/8             3/10
 *   0.70            8/8             2/10
 *   0.75            8/8             2/10
 *   0.78            7/8             1/10
 *
 * 0.78 is where the real questions start being lost, and losing a real
 * question to block one junk query is the wrong trade: expansion only
 * ever ADDS leads, while a missing expansion costs rank on a question
 * the user actually asked.
 *
 * This gates expansion only — it never suppresses a search.
 */
const MIN_VOCABULARY_SHARE = 0.70;

function vocabularyShare(bm25: BM25, qTerms: Set<string>): number {
  if (qTerms.size === 0) return 0;
  const postings = (bm25 as unknown as {
    postings: Map<string, unknown>;
  }).postings;
  let present = 0;
  for (const t of qTerms) if (postings.has(t)) present += 1;
  return present / qTerms.size;
}

/** How many documents a term occurs in. */
function docFreq(bm25: BM25, term: string): number {
  const postings = (bm25 as unknown as {
    postings: Map<string, { docs: number[] }>;
  }).postings.get(term);
  return postings ? postings.docs.length : 0;
}

/**
 * Can this token carry meaning into a query?
 *
 * 🔴 `analyze` DOES NOT FILTER ANYTHING — verified directly:
 * analyze('2 4 5 http в и на не') returns all eight tokens. On the real
 * 3292-chunk corpus that let relatedTerms answer a true question with
 * ["2","4","5","http"] and junk with ["hook","junk","байт"], costing
 * R@1 65%->55% and junk silence 70%->50%.
 */
function informative(term: string): boolean {
  // A bare number addresses nothing: "2" matches a version, a count, a
  // list marker and a date fragment with equal enthusiasm.
  if (/^\d+$/.test(term)) return false;
  // One or two characters are prepositions, conjunctions and list
  // bullets in both languages this corpus mixes.
  if (term.length <= 2) return false;
  return true;
}
