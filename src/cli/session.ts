// One search path, shared by every consumer: --search, --context and
// --hook — and through the first two, by the skill the model reaches
// for.
//
// WHY NOT A RESIDENT DAEMON. One was built and measured, and the
// numbers killed it:
//
//   model + ONNX WASM runtime        0.56 s   1.6 GB peak
//   + the index of 20 510 chunks     1.37 s   2.4 GB peak
//   a warm daemon answering          0.008 s  2.4 GB held
//
// The 2.4 GB is the cost of ONE search, not of the daemon — a cold
// call peaks at exactly the same figure and then gives it back. Holding
// that much resident between prompts turned out to be the worse trade,
// so the ~400 lines of socket, idle timer, stale-file recovery and
// per-project process were deleted and every call pays 1.4 s instead.
//
// Every consumer is now a one-shot process — the MCP server, which was
// the only long-lived one, is gone too (the skill calls this program as
// a tool instead). So a session builds its index once and exits with
// it; there is nothing to invalidate and no staleness to track.

import { RagStore } from './store.ts';
import { writeSearchLog, type Layout } from './workspace.ts';
import type { Embedder, Progress } from './types.ts';
import type { SearchMode, SearchResult, Searcher } from './search.ts';

/** A citation flattened for output: no classes, no Float32Array. */
export interface WireCitation {
  path: string;
  label: string | null;
  page: number | null;
  startSec: number | null;
  endSec: number | null;
  score: number;
  via: string;
  text: string;
}

export interface SearchOutcome {
  /** The citations the caller asked for, already flattened. */
  citations: WireCitation[];
  /**
   * How many citations BOTH arms agreed on, counted before the cut to
   * k.
   *
   * 🔴 `citations` is sliced to k, so it cannot answer "how much agreed"
   * — at k=1 one agreed hit and a hundred look identical. The junk
   * filter needs the real count: measured on the agent corpus, every
   * junk query that got past the agreement filter had exactly ONE
   * agreeing citation and all 20 real questions had two or more.
   */
  agreedFound: number;
  /**
   * The best agreed citation's score, 0 when nothing agreed — counted on
   * the full ranking, like `agreedFound` and for the same reason.
   */
  agreedTop: number;
  /** Everything the ranking produced — for callers that show sub-queries. */
  result: SearchResult;
  /** Where the full set was written, or null when nothing was logged. */
  log: string | null;
  project: string;
  tookMs: number;
}

export interface SessionSearchOptions {
  k?: number;
  mode?: SearchMode;
  minScore?: number;
  expand?: boolean;
  /**
   * Write the search into `searches/`. Default true, and `--hook` is
   * the one caller that passes false.
   *
   * 🔴 THE HOOK DID NOT ASK. It runs on EVERY prompt a developer types,
   * so logging it filled the history — and the Results screen, which is
   * a renderer of that directory — with the person's own chat messages,
   * where the searches they actually made used to be. Found with 208
   * logs in a real project, of which the recent ones were all prompts
   * addressed to the editor and not to this program.
   */
  log?: boolean;
  onProgress?: (p: Progress) => void;
}

/**
 * How many citations go into searches/*.json regardless of k.
 *
 * The log is not the output: it is read later, by hand or by another
 * tool, and there a wider net costs nothing while a missing hit cannot
 * be recovered — the search would have to be run again. Fifty is a
 * bound rather than a wish: without one, a query over a large base
 * would drag the whole ranked list into the file.
 */
export const LOG_CITATIONS = 50;

export class SearchSession {
  private store: RagStore | null = null;
  private embedder: Embedder | null = null;
  private searcher: Searcher | null = null;

  constructor(
    private layout: Layout,
    private makeEmbedder: (dbFile: string) => Promise<Embedder>,
  ) {}

  /** How many chunks are indexed — without building anything. */
  chunkCount(): number {
    this.store ??= new RagStore(this.layout.dbFile, 384);
    return this.store.chunkCount();
  }

  /**
   * The session's embedder, loaded if it is not loaded yet.
   *
   * 🔴 Exists so that indexing inside the hook REUSES the model the
   * search is about to need. Loading it costs ~4.5 s and dominates
   * everything else: a scan of 71 unchanged files is 0.3 s on top of an
   * already-loaded model, and 5.4 s if it loads its own. Two loads in
   * one hook would double the cost of every prompt.
   */
  async embedderFor(): Promise<Embedder> {
    this.embedder ??= await this.makeEmbedder(this.layout.dbFile);
    return this.embedder;
  }

  private async build(opts: SessionSearchOptions): Promise<void> {
    this.store ??= new RagStore(this.layout.dbFile, 384);
    if (this.searcher) return;

    // Measured on a real base: the model 812 ms, reading the chunks
    // plus building the index 490 ms, the search itself 8 ms. Nearly
    // two seconds of silence read as a hang, which is what the phases
    // are for.
    opts.onProgress?.({ phase: 'model', done: 0, total: 0 });
    this.embedder ??= await this.makeEmbedder(this.layout.dbFile);

    const { Searcher: S } = await import('./search.ts');
    this.searcher = new S(this.store, this.embedder, (done, total) => {
      opts.onProgress?.({ phase: 'load', done, total });
    });
    this.searcher.setDocsDir(this.layout.docsDir);
  }

  async search(query: string, opts: SessionSearchOptions = {}): Promise<SearchOutcome> {
    const t0 = Date.now();
    await this.build(opts);
    const { sourceOf } = await import('./search.ts');

    const k = Math.max(1, opts.k ?? 5);
    // The search runs once for the WIDER of the two numbers: the log
    // takes up to LOG_CITATIONS, the output takes k. Running it twice
    // would pay for the query embedding twice over.
    const result = await this.searcher!.search(query, {
      onProgress: () => opts.onProgress?.({ phase: 'query', done: 0, total: 0 }),
      k: Math.max(k, LOG_CITATIONS),
      expand: opts.expand !== false,
      mode: opts.mode ?? 'hybrid',
      ...(opts.minScore !== undefined ? { minScore: opts.minScore } : {}),
    });

    const log = opts.log === false ? null : await writeSearchLog(
      this.layout.searchesDir, query,
      result.citations.slice(0, LOG_CITATIONS)
        .map((c) => ({ path: sourceOf(c.chunk), text: c.chunk.text })),
    );

    return {
      // Counted on the FULL ranking, not on the slice below.
      agreedFound: result.citations.filter((c) => c.via === 'hybrid').length,
      agreedTop: result.citations.find((c) => c.via === 'hybrid')?.score ?? 0,
      citations: result.citations.slice(0, k).map((c) => ({
        path: c.chunk.path,
        label: c.chunk.label ?? null,
        page: c.chunk.page ?? null,
        startSec: c.chunk.startSec ?? null,
        endSec: c.chunk.endSec ?? null,
        score: Number(c.score.toFixed(5)),
        via: c.via,
        text: c.chunk.text,
      })),
      result,
      log,
      project: this.layout.project,
      tookMs: Date.now() - t0,
    };
  }

  close(): void {
    this.store?.close();
    this.store = null;
    this.searcher = null;
  }
}
