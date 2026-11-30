// RAG search over the database.
//
// Its main purpose is to feed context into a pipeline for any model, so
// the result has to be machine-readable and carry coordinates: a model
// that receives a citation without a page cannot refer to it, and the
// user cannot verify it.

import { VectorStore } from '../core/vector.mjs';
import { BM25, stem } from '../core/lexical.mjs';
import { rrf, expandQuery, asQuery, splitQuestions } from '../core/fusion.mjs';
import { link, mergeAdjacent, dropped } from '../core/cite.mjs';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { RagStore } from './store.ts';
import { Cooccurrence } from './cooccurrence.ts';
import type { Chunk, Citation, Embedder } from './types.ts';

export type SearchMode = 'hybrid' | 'vector' | 'lexical';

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
  /** The corpus vocabulary; null when it has not been built yet. */
  private cooc: Cooccurrence | null = null;

  /** Attaches the co-occurrence vocabulary. */
  setCooccurrence(c: Cooccurrence): void {
    this.cooc = c;
  }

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
      this.bm25.add(chunk.id, chunk.text);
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
      k = 5, pool = 20, expand = true, merge = true, mode = 'hybrid', onProgress,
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
      minScore = 0.811,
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

    for (const part of parts) {
      const exp = expand
        ? expandQuery(part, stem)
        : { query: part, added: [] as string[] };

      // The corpus vocabulary complements the heuristic: the rules
      // know only their own domain (insurance, HR), while the
      // vocabulary knows the user's. Order matters: rules first, corpus
      // second — the rules are more precise when they fire, but they
      // fire only half the time.
      let query = exp.query;
      const partAdded = [...exp.added];
      if (expand && this.cooc) {
        for (const t of this.cooc.expand(part)) {
          if (!partAdded.includes(t)) partAdded.push(t);
        }
        if (partAdded.length > exp.added.length) {
          query = `${exp.query} ${partAdded.slice(exp.added.length).join(' ')}`;
        }
      }

      queries.push(query);
      for (const a of partAdded) if (!added.includes(a)) added.push(a);

      if (mode !== 'vector') {
        lists.push(this.bm25.search(query, pool));
      }
      if (mode !== 'lexical' && this.vectors.size > 0) {
        onProgress?.();
        const [qv] = await this.embedder.embed([asQuery(query)]);
        if (qv) {
          // We cut by ABSOLUTE similarity before fusion: RRF works on
          // ranks, and after it the difference between 0.87 and 0.69 is
          // no longer visible.
          lists.push(this.vectors.search(qv, pool)
            .filter((h) => h.score >= minScore));
        }
      }
    }

    // One RRF over all lists at once: a chunk found by several
    // sub-queries rises — and rightly so, it answers a larger part of
    // the original question.
    const fused = rrf(lists, { limit: Math.max(k * 3, pool) });
    const lost = dropped(fused, this.byId);
    let cites = link(fused, this.byId, { limit: merge ? k * 2 : k });

    if (merge) {
      // mergeAdjacent CLEARS text: a merged chunk is described only by
      // the interval [start, end), and the text is restored from the
      // source. Without this step the first citation came back EMPTY
      // (visible in --json).
      const merged = mergeAdjacent(cites).slice(0, k);
      cites = await this.rehydrate(merged);
    }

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

/** Human-readable source label with its coordinate. */
export function sourceOf(chunk: Chunk): string {
  const name = chunk.path;
  if (chunk.label) return `${name} (${chunk.label})`;
  if (chunk.page !== undefined) return `${name} (p. ${chunk.page})`;
  return name;
}
