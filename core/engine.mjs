// The engine: it ties snapshots, chunking, two indexes and citations
// together.
//
// The embedder is passed IN FROM OUTSIDE as a {dim, embed(texts)}
// interface. The reason: in Node it is Transformers.js over a file
// cache, in a WebView the same thing over a fetch interception, in an
// extension possibly a remote endpoint. The engine must not know which
// of them it is.
//
// The storage comes from outside too: IndexedDB in the browser, a JSON
// file in the CLI.

import { VectorStore } from './vector.mjs';
import { BM25, stem } from './lexical.mjs';
import { chunkText, verifyOffsets } from './chunk.mjs';
import { rrf, expandQuery, asQuery, asPassage } from './fusion.mjs';
import { link, dropped, mergeAdjacent, rehydrate } from './cite.mjs';
import { diffSnapshots, hasWork, describe, pathsToPurge, pathsToIngest } from './snapshot.mjs';

/** @typedef {import('../types/index.js').Chunk} Chunk */
/** @typedef {import('../types/index.js').Citation} Citation */
/** @typedef {import('../types/index.js').FileEntry} FileEntry */

/**
 * @typedef {object} Embedder
 * @property {number} dim
 * @property {(texts: string[]) => Promise<Float32Array[]>} embed
 */

/**
 * @typedef {object} IndexProgress
 * @property {string} phase
 * @property {number} done
 * @property {number} total
 * @property {string} [file]
 */

export class Engine {
  /**
   * @param {object} opts
   * @param {Embedder} opts.embedder
   * @param {number} [opts.chunkTarget]
   * @param {number} [opts.chunkOverlap]
   */
  constructor({ embedder, chunkTarget = 900, chunkOverlap = 150 }) {
    this.embedder = embedder;
    this.chunkTarget = chunkTarget;
    this.chunkOverlap = chunkOverlap;
    this.vectors = new VectorStore(embedder.dim);
    this.bm25 = new BM25();
    /** @type {Map<string, Chunk>} */
    this.chunks = new Map();
    /** @type {Map<string, FileEntry>} */
    this.files = new Map();
    /** @type {Map<string, string>} path -> extracted text (for citations) */
    this.sources = new Map();
  }

  get chunkCount() {
    return this.chunks.size;
  }

  get fileCount() {
    return this.files.size;
  }

  /**
   * A full synchronisation with the state on disk.
   *
   * @param {Map<string, FileEntry>} disk the current snapshot
   * @param {(path: string) => Promise<string>} readText how to get the text
   * @param {(p: IndexProgress) => void} [onProgress]
   * @returns {Promise<{added: number, changed: number, removed: number, renamed: number, chunks: number, summary: string}>}
   */
  async sync(disk, readText, onProgress) {
    const prev = this.files;
    const d = diffSnapshots(
      new Map([...disk].map(([p, e]) => [p, { hash: e.hash, size: e.size }])),
      new Map([...prev].map(([p, e]) => [p, { hash: e.hash, size: e.size }])),
    );

    // 1. Renames — no re-embedding, only a path change
    for (const r of d.renamed) {
      this._renamePath(r.from, r.to);
    }

    // 2. Deleting stale chunks BEFORE adding new ones: otherwise both
    // versions of a changed document end up in the results
    const purge = pathsToPurge(d);
    if (purge.length) this._purge(purge);

    // 3. Indexing the new and the changed
    const toIngest = pathsToIngest(d);
    let newChunks = 0;
    for (let i = 0; i < toIngest.length; i++) {
      const path = toIngest[i];
      if (path === undefined) continue;
      onProgress?.({ phase: 'read', done: i, total: toIngest.length, file: path });
      const text = await readText(path);
      newChunks += await this._ingest(path, text, (done, total) => {
        onProgress?.({ phase: 'embed', done, total, file: path });
      });
      const entry = disk.get(path);
      if (entry) this.files.set(path, entry);
    }

    // 4. Refreshing the records of unchanged files (in case of new fields)
    for (const path of d.same) {
      const entry = disk.get(path);
      if (entry) this.files.set(path, entry);
    }

    onProgress?.({ phase: 'done', done: toIngest.length, total: toIngest.length });

    return {
      added: d.added.length,
      changed: d.changed.length,
      removed: d.removed.length,
      renamed: d.renamed.length,
      chunks: newChunks,
      summary: hasWork(d) ? describe(d) : describe(d),
    };
  }

  /**
   * @param {string} path
   * @param {string} text
   * @param {(done: number, total: number) => void} [onProgress]
   * @returns {Promise<number>}
   */
  async _ingest(path, text, onProgress) {
    const chunks = chunkText(text, {
      path,
      target: this.chunkTarget,
      overlap: this.chunkOverlap,
    });
    if (chunks.length === 0) return 0;

    // The coordinate invariant is checked DURING INDEXING and not only
    // in the tests: broken coordinates have to fail immediately instead
    // of surfacing as a wrong citation
    const bad = verifyOffsets(text, chunks);
    if (bad.length) {
      throw new Error(`broken chunk coordinates in ${path}: ${bad[0]}`);
    }

    this.sources.set(path, text);

    // Embeddings in batches. THE SIZE WAS CHOSEN BY MEASUREMENT
    // (test/strata-probe.mjs, median of 3 runs on this device), not by
    // eye:
    //    1 text   — 227 ms per text
    //    8        — 210 ms per text
    //   12        — 130 ms per text   <- the gain starts here
    //   24        — 139 ms per text
    //   48        — 128 ms per text   <- the plateau
    // We take 24: on the plateau, yet it does not blow up the memory
    // peak and reports progress often enough for the indicator not to
    // look stuck. This is the same idea as "reading in large blocks" in
    // Strata: the per-call overhead is spread across the batch. A 1.75x
    // speed-up.
    const BATCH = 24;
    for (let i = 0; i < chunks.length; i += BATCH) {
      const slice = chunks.slice(i, i + BATCH);
      const vecs = await this.embedder.embed(slice.map((c) => asPassage(c.text)));
      slice.forEach((c, j) => {
        const v = vecs[j];
        if (!v) return;
        this.chunks.set(c.id, c);
        this.vectors.add(c.id, v);
        this.bm25.add(c.id, c.text);
      });
      onProgress?.(Math.min(i + BATCH, chunks.length), chunks.length);
    }
    return chunks.length;
  }

  /**
   * @param {string[]} paths
   */
  _purge(paths) {
    const set = new Set(paths);
    /** @type {(id: string) => boolean} */
    const doomed = (id) => {
      const c = this.chunks.get(id);
      return c ? set.has(c.path) : true;
    };
    this.vectors.removeWhere(doomed);
    this.bm25.removeWhere(doomed, (id) => this.chunks.get(id)?.text);
    for (const [id, c] of [...this.chunks]) {
      if (set.has(c.path)) this.chunks.delete(id);
    }
    for (const p of paths) {
      this.files.delete(p);
      this.sources.delete(p);
    }
  }

  /**
   * A rename: the chunks are kept, only the path and the ids change.
   * @param {string} from
   * @param {string} to
   */
  _renamePath(from, to) {
    /** @type {Array<[string, string]>} old id -> new id */
    const remap = [];
    for (const [id, c] of [...this.chunks]) {
      if (c.path !== from) continue;
      const newId = `${to}#${c.ord}`;
      this.chunks.delete(id);
      this.chunks.set(newId, { ...c, id: newId, path: to });
      remap.push([id, newId]);
    }
    for (const [oldId, newId] of remap) {
      const i = this.vectors.ids.indexOf(oldId);
      if (i >= 0) this.vectors.ids[i] = newId;
      const j = this.bm25.ids.indexOf(oldId);
      if (j >= 0) this.bm25.ids[j] = newId;
    }
    const entry = this.files.get(from);
    if (entry) {
      this.files.delete(from);
      this.files.set(to, { ...entry, path: to });
    }
    const src = this.sources.get(from);
    if (src !== undefined) {
      this.sources.delete(from);
      this.sources.set(to, src);
    }
  }

  /**
   * Search: query expansion -> BM25 + vector -> RRF -> citations.
   *
   * @param {string} question
   * @param {object} [opts]
   * @param {number} [opts.k] how many citations to return
   * @param {number} [opts.pool] depth of each list before fusion
   * @param {boolean} [opts.expand] whether to expand the query
   * @param {boolean} [opts.merge] whether to merge neighbouring citations
   * @param {number[]} [opts.weights] weights [lexical, vector] for RRF
   * @param {'hybrid'|'vector'|'lexical'} [opts.mode] the search mode
   * @returns {Promise<{citations: Citation[], query: string, added: string[], dropped: string[]}>}
   */
  async search(question, { k = 5, pool = 20, expand = true, merge = true, weights, mode = 'hybrid' } = {}) {
    const exp = expand ? expandQuery(question, stem) : { query: question, added: [] };

    const lex = mode === 'vector' ? [] : this.bm25.search(exp.query, pool);

    let vec = /** @type {import('../types/index.js').Hit[]} */ ([]);
    if (mode !== 'lexical' && this.vectors.size > 0) {
      const [qv] = await this.embedder.embed([asQuery(exp.query)]);
      if (qv) vec = this.vectors.search(qv, pool);
    }

    const fused = rrf([lex, vec], {
      limit: Math.max(k * 3, pool),
      ...(weights ? { weights } : {}),
    });
    const lost = dropped(fused, this.chunks);
    let cites = link(fused, this.chunks, { limit: merge ? k * 2 : k });
    if (merge) {
      cites = rehydrate(mergeAdjacent(cites), (p) => this.sources.get(p)).slice(0, k);
    }

    return { citations: cites, query: exp.query, added: exp.added, dropped: lost };
  }
}
