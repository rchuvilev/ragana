// A cache of embeddings keyed by the text's hash.
//
// THE IDEA IS BORROWED FROM STRATA (its own docs/HOW_IT_WORKS.md): keep the hot
// things in fast storage and compute the rest in place. Our task is
// different — the 113 MB model fits whole, so there are no experts to
// swap out — but the principle carries over to another level: do not
// recompute what has already been computed.
//
// WHAT TRANSFERS AND WHAT DOES NOT (decided by measurement, not by
// reasoning):
//
//  ✅ "Read in large blocks" -> batching the embeddings.
//     Measured (median of 3 runs): 1 text 227 ms, 12 texts 130 ms per
//     text, 48 texts 128 ms per text. A plateau from ~12 on. Applied:
//     BATCH 8 -> 24, a 1.75x speed-up. This is the only technique that
//     produced a direct win.
//
//  ✅ "Hot data in fast memory" -> this cache plus a resident mode.
//     Loading the model takes 6.0 s = the cost of 29 embeddings. For a
//     CLI that starts up for every search this is the DOMINANT expense.
//
//  ❌ Running GPU and CPU in parallel. There is nothing to parallelise:
//     a single WASM backend. numThreads measured: 1 -> 1004 ms, 2 ->
//     992 ms, 4 -> 988 ms for 8 texts, i.e. a 1.6% difference — within
//     the noise. The reason is known: ORT creates its worker through a
//     blob: URL, which Node does not load, so the threads never
//     actually turn on.
//
//  ❌ Speculative decoding ("guess, then verify"). A technique for
//     AUTOREGRESSIVE generation: a draft from a cheap model, checked by
//     an expensive one. An embedder is a single encoder pass, there is
//     nothing to predict. It will make sense only if we add answer
//     generation.
//
//  ❌ Offloading experts to SSD. The model is entirely in memory anyway.

import { Database } from 'bun:sqlite';

export interface CacheStats {
  hits: number;
  misses: number;
  stored: number;
}

/**
 * A vector cache that survives a process restart.
 *
 * The key is the hash of the TEXT together with the model's name:
 * changing the model has to invalidate the cache, otherwise we end up
 * with vectors from different spaces in one index, which quietly breaks
 * ranking.
 */
export class EmbeddingCache {
  private db: Database;
  private stats: CacheStats = { hits: 0, misses: 0, stored: 0 };

  constructor(dbFile: string, private model: string, private dim: number) {
    this.db = new Database(dbFile, { create: true });
    // 🔴 BEFORE journal_mode, not after. Switching to WAL takes a lock
    // of its own, so with the timeout set on the next line that very
    // statement is the one that fails — "database is locked" from a
    // connection that was told to wait five seconds. Found by two
    // commands racing to create a FRESH database, which is what the
    // terminal shell does on its first refresh.
    this.db.exec('PRAGMA busy_timeout = 5000');
    // 🔴 journal_mode IS A PROPERTY OF THE FILE, not of this connection,
    // and SQLite does NOT run the busy handler for it: while another
    // connection holds a transaction the switch returns SQLITE_BUSY on
    // the spot, whatever busy_timeout says. Two commands racing to
    // create a FRESH database is enough — which is exactly what a shell
    // does when its first refresh runs --status and --projects at once,
    // and it died with "database is locked" before the window had
    // drawn a frame. Tolerated rather than retried: whoever holds the
    // file either already set WAL or is about to.
    try {
      this.db.exec('PRAGMA journal_mode = WAL');
    } catch { /* another connection owns the file right now */ }
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS embedding_cache (
        key   TEXT PRIMARY KEY,
        model TEXT NOT NULL,
        dim   INTEGER NOT NULL,
        vec   BLOB NOT NULL,
        used  INTEGER NOT NULL DEFAULT 0,
        at    INTEGER NOT NULL
      )
    `);
    // An index by frequency: needed to evict the least used entries —
    // a direct analogue of Strata's adaptive cache, only over texts.
    this.db.exec('CREATE INDEX IF NOT EXISTS idx_cache_used ON embedding_cache(used, at)');
  }

  private keyOf(text: string): string {
    const h = new Bun.CryptoHasher('sha256');
    h.update(`${this.model}\u0000${this.dim}\u0000${text}`);
    return h.digest('hex');
  }

  get(text: string): Float32Array | null {
    const row = this.db.query<{ vec: Uint8Array }, [string]>(
      'SELECT vec FROM embedding_cache WHERE key = ?',
    ).get(this.keyOf(text));
    if (!row) {
      this.stats.misses++;
      return null;
    }
    this.stats.hits++;
    const key = this.keyOf(text);
    this.db.run('UPDATE embedding_cache SET used = used + 1 WHERE key = ?', [key]);
    const buf = row.vec;
    return new Float32Array(buf.buffer, buf.byteOffset, buf.byteLength / 4);
  }

  put(text: string, vec: Float32Array): void {
    this.db.run(
      'INSERT OR REPLACE INTO embedding_cache (key, model, dim, vec, used, at) VALUES (?, ?, ?, ?, 1, ?)',
      [this.keyOf(text), this.model, this.dim,
       new Uint8Array(vec.buffer, vec.byteOffset, vec.byteLength), Date.now()],
    );
    this.stats.stored++;
  }

  /** Evicting the least used entries so the cache does not grow forever. */
  prune(keep = 50_000): number {
    const total = this.db.query<{ n: number }, []>(
      'SELECT COUNT(*) AS n FROM embedding_cache',
    ).get()?.n ?? 0;
    if (total <= keep) return 0;
    this.db.run(
      `DELETE FROM embedding_cache WHERE key IN (
         SELECT key FROM embedding_cache ORDER BY used ASC, at ASC LIMIT ?
       )`, [total - keep],
    );
    return total - keep;
  }

  getStats(): CacheStats & { hitRate: number } {
    const seen = this.stats.hits + this.stats.misses;
    return { ...this.stats, hitRate: seen === 0 ? 0 : this.stats.hits / seen };
  }

  close(): void {
    this.db.close();
  }
}

/**
 * Wraps an embedder in the cache.
 *
 * A batch is split into the known and the unknown; the model receives
 * ONLY the unknown part, and batching does not suffer — on the
 * contrary, the batch of misses stays dense.
 */
export function withCache(
  embedder: { dim: number; embed: (texts: string[]) => Promise<Float32Array[]> },
  cache: EmbeddingCache,
): { dim: number; embed: (texts: string[]) => Promise<Float32Array[]> } {
  return {
    dim: embedder.dim,
    async embed(texts) {
      const out = new Array<Float32Array | null>(texts.length).fill(null);
      const missIdx: number[] = [];
      const missTexts: string[] = [];

      for (let i = 0; i < texts.length; i++) {
        const hit = cache.get(texts[i]!);
        if (hit) out[i] = hit;
        else {
          missIdx.push(i);
          missTexts.push(texts[i]!);
        }
      }

      if (missTexts.length > 0) {
        const fresh = await embedder.embed(missTexts);
        for (let j = 0; j < missIdx.length; j++) {
          const v = fresh[j];
          if (!v) continue;
          out[missIdx[j]!] = v;
          cache.put(missTexts[j]!, v);
        }
      }

      // An empty vector instead of null: the caller should not have to
      // deal with holes, and a zero vector gives zero similarity — that
      // is, it simply never reaches the results.
      return out.map((v) => v ?? new Float32Array(embedder.dim));
    },
  };
}
