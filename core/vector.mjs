// Vector search: a flat scan over a Float32Array.
//
// Why not HNSW: embedding ONE query costs ~438 ms on a Snapdragon 732G
// (measured 2026-11-22, multilingual-e5-small, ONNX/WASM). Scanning
// 5000 vectors of 384 dimensions is 1.9M FMAs, single milliseconds. An
// index speeds up the 2% of the time nobody notices anyway, and costs a
// WASM dependency that breaks in an MV3 extension. This is measured in
// bench(), not assumed.

/** Default dimensionality: multilingual-e5-small. */
export const DIM = 384;

/**
 * Cosine similarity for PRE-NORMALISED vectors = the dot product.
 * Normalisation happens once on insert, not on every comparison.
 */
/**
 * @param {Float32Array} a
 * @param {Float32Array} b
 * @param {number} [offB]
 * @param {number} [dim]
 * @returns {number}
 */
export function dot(a, b, offB = 0, dim = a.length) {
  let s = 0;
  for (let i = 0; i < dim; i++) s += (a[i] ?? 0) * (b[offB + i] ?? 0);
  return s;
}

/**
 * Normalises a vector in place. Returns the same vector.
 * @param {Float32Array} v
 * @returns {Float32Array}
 */
export function normalize(v) {
  let s = 0;
  for (let i = 0; i < v.length; i++) s += (v[i] ?? 0) ** 2;
  const n = Math.sqrt(s);
  if (n > 0) for (let i = 0; i < v.length; i++) v[i] = (v[i] ?? 0) / n;
  return v;
}

/**
 * Vector storage in one contiguous Float32Array.
 *
 * One big typed matrix rather than an array of arrays: that means
 * sequential memory access and no 5000 small objects to press on the
 * garbage collector.
 */
export class VectorStore {
  /**
   * @param {number} [dim]
   * @param {number} [capacity]
   */
  constructor(dim = DIM, capacity = 1024) {
    this.dim = dim;
    this.size = 0;
    this.data = new Float32Array(dim * capacity);
    /** @type {string[]} */
    this.ids = [];
  }

  get capacity() {
    return this.data.length / this.dim;
  }

  /**
   * Doubles the capacity, preserving what is already written.
   * @param {number} minCapacity
   */
  _grow(minCapacity) {
    let cap = Math.max(1, this.capacity);
    while (cap < minCapacity) cap *= 2;
    const next = new Float32Array(this.dim * cap);
    next.set(this.data.subarray(0, this.size * this.dim));
    this.data = next;
  }

  /**
   * Adds a vector (copied and normalised). Returns its index.
   * @param {string} id
   * @param {Float32Array | number[]} vec
   * @returns {number}
   */
  add(id, vec) {
    if (vec.length !== this.dim) {
      throw new Error(`dimensionality ${vec.length} != ${this.dim}`);
    }
    if (this.size + 1 > this.capacity) this._grow(this.size + 1);
    const off = this.size * this.dim;
    this.data.set(vec, off);
    normalize(this.data.subarray(off, off + this.dim));
    this.ids.push(id);
    return this.size++;
  }

  /**
   * Removes every vector whose id satisfies the predicate.
   *
   * Compaction in place: the live rows shift towards the beginning.
   * Needed for "excluding deleted files" — without it the index only
   * grows and starts citing documents that are no longer on disk.
   *
   * @param {(id: string) => boolean} pred
   * @returns {number} how many were removed
   */
  removeWhere(pred) {
    let write = 0;
    /** @type {string[]} */
    const keptIds = [];
    for (let read = 0; read < this.size; read++) {
      const id = this.ids[read];
      if (id === undefined || pred(id)) continue;
      if (write !== read) {
        this.data.copyWithin(
          write * this.dim,
          read * this.dim,
          (read + 1) * this.dim,
        );
      }
      keptIds.push(id);
      write++;
    }
    const removed = this.size - write;
    this.size = write;
    this.ids = keptIds;
    return removed;
  }

  /**
   * Top-k by cosine similarity. The query is normalised (not in place).
   *
   * Insertion into a small sorted array instead of sorting everything:
   * with k=5 and n=5000 that is 5000 comparisons instead of n·log n.
   *
   * @param {Float32Array | number[]} query
   * @param {number} [k]
   * @returns {import('../types/index.js').Hit[]}
   */
  search(query, k = 5) {
    if (this.size === 0) return [];
    const q = normalize(Float32Array.from(query));
    /** @type {import('../types/index.js').Hit[]} */
    const top = [];
    for (let i = 0; i < this.size; i++) {
      const score = dot(q, this.data, i * this.dim, this.dim);
      const id = this.ids[i] ?? '';
      const worst = top[top.length - 1];
      if (top.length < k) {
        top.push({ index: i, id, score });
        top.sort((a, b) => b.score - a.score);
      } else if (worst && score > worst.score) {
        top[top.length - 1] = { index: i, id, score };
        top.sort((a, b) => b.score - a.score);
      }
    }
    return top;
  }

  /**
   * A flat dump for IndexedDB: one ArrayBuffer plus a list of ids.
   * @returns {import('../types/index.js').SerializedVectors}
   */
  serialize() {
    return {
      dim: this.dim,
      size: this.size,
      ids: this.ids.slice(),
      data: this.data.slice(0, this.size * this.dim),
    };
  }

  /**
   * @param {import('../types/index.js').SerializedVectors} obj
   * @returns {VectorStore}
   */
  static deserialize(obj) {
    const vs = new VectorStore(obj.dim, Math.max(1, obj.size));
    vs.data.set(obj.data);
    vs.size = obj.size;
    vs.ids = obj.ids.slice();
    return vs;
  }
}
