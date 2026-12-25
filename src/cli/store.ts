// The RAG database on bun:sqlite.
//
// SQLite rather than JSON: with 10,000 chunks the JSON would have to be
// read and written whole on every change to a single file, while
// incremental indexing is at the core of the requirements. On top of
// that the database survives a process crash, which matters for an
// indexing run that lasts minutes.
//
// Vectors are stored as a BLOB (a Float32Array as it is) rather than an
// array of numbers: 384 floats = 1536 bytes against ~4 KB in JSON, and
// reading needs no parsing.

import { Database } from 'bun:sqlite';
import type { Chunk } from './types.ts';

export interface StoredFile {
  rel: string;
  hash: string;
  size: number;
  mtime: number;
  kind: string;
  method: string;
  units: number;
  chunks: number;
  indexedAt: number;
}

export class RagStore {
  private db: Database;

  constructor(dbFile: string, private dim: number) {
    this.db = new Database(dbFile, { create: true });
    // 🔴 bun:sqlite leaves busy_timeout at 0, so a second writer does
    // not queue — it is refused on the spot with SQLITE_BUSY. WAL
    // allows one writer at a time and there are regularly two on this
    // very file: the embedding cache (src/cli/cache.ts) stores the
    // query's vector on EVERY search, including the hook's, while an
    // indexing run holds a write transaction. The hook's only failure
    // mode is silence, so that collision would have shown up as context
    // simply no longer being injected, with nothing saying why.
    //
    // 🔴 AND IT GOES BEFORE journal_mode, not after. Switching to WAL
    // takes a lock of its own, so with the timeout set on the next line
    // that very statement is the one that fails — "database is locked"
    // from a connection that had just been told to wait five seconds.
    // Found by two commands racing to create a FRESH database, which is
    // exactly what the terminal shell does on its first refresh.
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
    // synchronous=NORMAL: with WAL this is enough to survive a process
    // crash, while a full fsync on every insert would slow indexing
    // down several times over on phone flash storage.
    this.db.exec('PRAGMA synchronous = NORMAL');
    this.migrate();
  }

  private migrate(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS files (
        rel       TEXT PRIMARY KEY,
        hash      TEXT NOT NULL,
        size      INTEGER NOT NULL,
        mtime     INTEGER NOT NULL,
        kind      TEXT NOT NULL,
        method    TEXT NOT NULL,
        units     INTEGER NOT NULL,
        chunks    INTEGER NOT NULL,
        indexedAt INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS chunks (
        id      TEXT PRIMARY KEY,
        rel     TEXT NOT NULL,
        ord     INTEGER NOT NULL,
        text    TEXT NOT NULL,
        start   INTEGER NOT NULL,
        end     INTEGER NOT NULL,
        page    INTEGER,
        startSec REAL,
        endSec   REAL,
        label   TEXT,
        heading TEXT,
        vec     BLOB
      );
      CREATE INDEX IF NOT EXISTS idx_chunks_rel ON chunks(rel);
      CREATE TABLE IF NOT EXISTS meta (
        key   TEXT PRIMARY KEY,
        value TEXT NOT NULL
      );
    `);

    // Databases created before headings existed get the column added
    // rather than rebuilt: a reindex of 21 000 chunks costs 45 minutes,
    // and until a file is reindexed an empty heading simply behaves
    // like today.
    const cols = this.db.query<{ name: string }, []>(
      'PRAGMA table_info(chunks)',
    ).all().map((c) => c.name);
    if (!cols.includes('heading')) {
      this.db.exec('ALTER TABLE chunks ADD COLUMN heading TEXT');
    }
  }

  get dimension(): number {
    return this.dim;
  }

  // ---------- files ----------

  allFiles(): Map<string, StoredFile> {
    const rows = this.db.query<StoredFile, []>('SELECT * FROM files').all();
    return new Map(rows.map((r) => [r.rel, r]));
  }

  putFile(f: StoredFile): void {
    this.db.run(
      `INSERT OR REPLACE INTO files
       (rel, hash, size, mtime, kind, method, units, chunks, indexedAt)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [f.rel, f.hash, f.size, f.mtime, f.kind, f.method, f.units, f.chunks, f.indexedAt],
    );
  }

  /**
   * Deletes a file and ALL of its chunks in one transaction.
   * A partial deletion would leave citations from a document that no
   * longer exists — the worst kind of failure, because it is silent.
   */
  deleteFile(rel: string): number {
    const tx = this.db.transaction((r: string) => {
      const n = this.db.query<{ n: number }, [string]>(
        'SELECT COUNT(*) AS n FROM chunks WHERE rel = ?',
      ).get(r)?.n ?? 0;
      this.db.run('DELETE FROM chunks WHERE rel = ?', [r]);
      this.db.run('DELETE FROM files WHERE rel = ?', [r]);
      return n;
    });
    return tx(rel);
  }

  // ---------- chunks ----------

  putChunks(rel: string, chunks: Chunk[], vectors: Float32Array[]): void {
    const insert = this.db.prepare(
      `INSERT OR REPLACE INTO chunks
       (id, rel, ord, text, start, end, page, startSec, endSec, label, heading, vec)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    const tx = this.db.transaction(() => {
      // The file's old chunks are removed INSIDE the same transaction:
      // otherwise a crash between the delete and the insert would leave
      // the file with no chunks while counting as indexed.
      this.db.run('DELETE FROM chunks WHERE rel = ?', [rel]);
      for (let i = 0; i < chunks.length; i++) {
        const c = chunks[i]!;
        const v = vectors[i];
        insert.run(
          c.id, rel, c.ord, c.text, c.start, c.end,
          c.page ?? null, c.startSec ?? null, c.endSec ?? null, c.label ?? null,
          c.heading ?? null,
          v ? new Uint8Array(v.buffer, v.byteOffset, v.byteLength) : null,
        );
      }
    });
    tx();
  }

  chunkCount(): number {
    return this.db.query<{ n: number }, []>(
      'SELECT COUNT(*) AS n FROM chunks',
    ).get()?.n ?? 0;
  }

  fileCount(): number {
    return this.db.query<{ n: number }, []>(
      'SELECT COUNT(*) AS n FROM files',
    ).get()?.n ?? 0;
  }

  /** All chunks with their vectors — for building the search index. */
  loadChunks(): Array<Chunk & { vec: Float32Array | null }> {
    type Row = {
      id: string; rel: string; ord: number; text: string;
      start: number; end: number;
      page: number | null; startSec: number | null; endSec: number | null;
      label: string | null; heading: string | null; vec: Uint8Array | null;
    };
    const rows = this.db.query<Row, []>(
      'SELECT * FROM chunks ORDER BY rel, ord',
    ).all();
    return rows.map((r) => ({
      id: r.id,
      path: r.rel,
      ord: r.ord,
      text: r.text,
      start: r.start,
      end: r.end,
      ...(r.page !== null ? { page: r.page } : {}),
      ...(r.startSec !== null ? { startSec: r.startSec } : {}),
      ...(r.endSec !== null ? { endSec: r.endSec } : {}),
      ...(r.label !== null ? { label: r.label } : {}),
      ...(r.heading !== null ? { heading: r.heading } : {}),
      vec: r.vec
        ? new Float32Array(r.vec.buffer, r.vec.byteOffset, r.vec.byteLength / 4)
        : null,
    }));
  }

  getMeta(key: string): string | null {
    return this.db.query<{ value: string }, [string]>(
      'SELECT value FROM meta WHERE key = ?',
    ).get(key)?.value ?? null;
  }

  setMeta(key: string, value: string): void {
    this.db.run('INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)', [key, value]);
  }

  /**
   * Drops the co-occurrence vocabulary an older version built here.
   *
   * 🔴 MEASURED ON A REAL BASE: 15.6 million rows, and the file went
   * from 1630 MB to 150 MB in 10.7 s with all 25 574 chunks intact —
   * for a query expansion that was off by default and made ranking
   * WORSE on a small corpus (MRR 0.89 -> 0.85). The feature is gone;
   * this is the migration that gives the disk back, and it is a no-op
   * on an index built since.
   *
   * ⚠️ THE EXISTENCE CHECK IS WHAT MAKES IT CHEAP. `DROP TABLE IF
   * EXISTS` costs nothing, but the VACUUM after it rewrites the whole
   * file — ten seconds on this base — so it must not run on every
   * index. VACUUM cannot run inside a transaction; this is called
   * before any is open.
   *
   * 🔴 AND THE VACUUM IS ALLOWED TO FAIL. It writes a second copy of
   * the database before replacing the original, so on a full disk it
   * throws — and the drops have already committed by then, which is
   * the part that matters. Letting that abort an index run would mean
   * a machine low on space could no longer index at all.
   */
  dropLegacyVocabulary(): void {
    const found = this.db.query(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name IN ('cooc', 'term_freq')",
    ).all();
    if (found.length === 0) return;
    this.db.exec('DROP TABLE IF EXISTS cooc');
    this.db.exec('DROP TABLE IF EXISTS term_freq');
    try {
      this.db.exec('VACUUM');
    } catch {
      // The rows are gone; the pages they held stay claimed until the
      // next VACUUM finds room. Nothing above this needs to know.
    }
  }

  clear(): void {
    const tx = this.db.transaction(() => {
      this.db.run('DELETE FROM chunks');
      this.db.run('DELETE FROM files');
      this.db.run('DELETE FROM meta');
    });
    tx();
  }

  close(): void {
    this.db.close();
  }
}
