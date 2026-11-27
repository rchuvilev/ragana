// One search path, shared by every consumer: --search, --context,
// --hook and MCP.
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
// What survives from that work is the reuse INSIDE a process: an MCP
// server is long-lived by nature, so it builds the index once and
// rebuilds only when the indexer stamps a new generation. A one-shot
// CLI call builds it once and exits.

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
  /** Everything the ranking produced — for callers that show sub-queries. */
  result: SearchResult;
  /** Where the full set was written. */
  log: string;
  project: string;
  tookMs: number;
}

export interface SessionSearchOptions {
  k?: number;
  mode?: SearchMode;
  minScore?: number;
  expand?: boolean;
  cooc?: boolean;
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
  /** The index generation the in-memory index was built from. */
  private builtFrom = '';

  constructor(
    private layout: Layout,
    private makeEmbedder: (dbFile: string) => Promise<Embedder>,
  ) {}

  /**
   * What the in-memory index was built from.
   *
   * 🔴 FILE TIMES ARE USELESS HERE, and both obvious variants were
   * tried. The mtime of ragana-db.sqlite never moves, because the
   * database runs in `journal_mode = WAL` and an --index run appends to
   * the -wal file. Watching the -wal instead made a long-lived process
   * rebuild on EVERY request, because the embedding cache
   * (src/cache.ts) shares the same database and writes the query's
   * vector on every search — the process was invalidating itself.
   *
   * So freshness keys on the INDEX: the generation the indexer stamps
   * at the end of a run, which is the only event that changes what is
   * searched. A database indexed before generations existed falls back
   * to the chunk count, which at least catches additions and deletions.
   */
  private generation(): string {
    if (!this.store) return '';
    try {
      return this.store.getMeta('generation') ?? `n${this.store.chunkCount()}`;
    } catch {
      return '';
    }
  }

  /** How many chunks are indexed — without building anything. */
  chunkCount(): number {
    this.store ??= new RagStore(this.layout.dbFile, 384);
    return this.store.chunkCount();
  }

  private async build(opts: SessionSearchOptions): Promise<void> {
    this.store ??= new RagStore(this.layout.dbFile, 384);
    if (this.searcher && this.generation() === this.builtFrom) return;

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

    // The corpus vocabulary is opt-in: on a small corpus it MAKES
    // ranking WORSE (measured: MRR 0.89 -> 0.85), because the
    // statistics cannot tell a term from a function word.
    if (opts.cooc) {
      const { Cooccurrence } = await import('./cooccurrence.ts');
      this.searcher.setCooccurrence(new Cooccurrence(this.layout.dbFile));
    }
    this.builtFrom = this.generation();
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

    const log = await writeSearchLog(
      this.layout.searchesDir, query,
      result.citations.slice(0, LOG_CITATIONS)
        .map((c) => ({ path: sourceOf(c.chunk), text: c.chunk.text })),
    );

    return {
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
