// Storage of filesystem snapshots by timestamp.
//
// WHY A SEPARATE TABLE BUT NOT A SEPARATE DATABASE:
// IndexedDB cannot run a transaction across TWO databases. If snapshots
// lived in their own database, "the snapshot is written" and "the index
// is updated" could not be atomic: the process gets killed between them
// (on Android that is routine, WebViews are evicted in the background)
// => the snapshot claims the files are indexed while there are no
// chunks. The index is quietly corrupted and can only be fixed by a
// full rebuild. One store in the shared database => both writes go in
// one transaction.
//
// A snapshot is stored as ONE record holding the whole file list rather
// than a row per file: a snapshot is always read and written whole, and
// 5000 put() calls on a phone cost seconds against milliseconds for a
// single object.

export const SNAPSHOTS = 'snapshots';

/**
 * The snapshot structure. files: Map -> a plain object for structured clone.
 * @param {string} root
 * @param {Map<string, import('../types/index.js').FileEntry>} filesMap
 * @param {{ts?: number, note?: string}} [opts]
 * @returns {import('../types/index.js').Snapshot}
 */
export function makeSnapshot(root, filesMap, { ts = Date.now(), note = '' } = {}) {
  /** @type {Record<string, import('../types/index.js').SnapshotFile>} */
  const files = {};
  let bytes = 0;
  for (const [path, e] of filesMap) {
    files[path] = {
      hash: e.hash,
      size: e.size,
      mtime: e.mtime || 0,
      format: e.format || 'unknown',
      parserVersion: e.parserVersion || 0,
    };
    bytes += e.size || 0;
  }
  return { ts, root, note, count: filesMap.size, bytes, files };
}

/**
 * Back into a Map for diffSnapshots.
 * @param {import('../types/index.js').Snapshot | null | undefined} snap
 * @returns {Map<string, import('../types/index.js').FileEntry>}
 */
export function snapshotToMap(snap) {
  /** @type {Map<string, import('../types/index.js').FileEntry>} */
  const m = new Map();
  if (!snap) return m;
  for (const [path, e] of Object.entries(snap.files)) {
    m.set(path, { path, ...e });
  }
  return m;
}

// A REQUEST and a TRANSACTION finish with DIFFERENT events: for an
// IDBRequest that is onsuccess, for an IDBTransaction oncomplete. One
// shared promisify(tx) hung forever (a transaction's onsuccess never
// fires), and node:test reported that as 'Promise resolution is still
// pending' while printing '# fail 0'. Hence two separate functions.
/**
 * @template T
 * @param {IDBRequest<T>} req
 * @returns {Promise<T>}
 */
const promisify = (req) =>
  new Promise((res, rej) => {
    req.onsuccess = () => res(req.result);
    req.onerror = () => rej(req.error);
  });

/**
 * @param {IDBTransaction} tx
 * @returns {Promise<void>}
 */
const txDone = (tx) =>
  new Promise((res, rej) => {
    tx.oncomplete = () => res();
    tx.onerror = () => rej(tx.error);
    tx.onabort = () => rej(tx.error || new Error('transaction aborted'));
  });

export class SnapshotLog {
  /** @param {IDBDatabase} db */
  constructor(db) {
    this.db = db;
  }

  /**
   * Called from the shared database's onupgradeneeded.
   * @param {IDBDatabase} db
   */
  static upgrade(db) {
    if (!db.objectStoreNames.contains(SNAPSHOTS)) {
      const s = db.createObjectStore(SNAPSHOTS, { keyPath: 'ts' });
      s.createIndex('byRoot', 'root', { unique: false });
    }
  }

  /**
   * @param {import('../types/index.js').Snapshot} snap
   * @returns {Promise<number>}
   */
  async put(snap) {
    const tx = this.db.transaction([SNAPSHOTS], 'readwrite');
    await promisify(tx.objectStore(SNAPSHOTS).put(snap));
    return snap.ts;
  }

  /**
   * The most recent snapshot for the root, or null.
   * @param {string} root
   * @returns {Promise<import('../types/index.js').Snapshot | null>}
   */
  async latest(root) {
    const tx = this.db.transaction([SNAPSHOTS], 'readonly');
    const idx = tx.objectStore(SNAPSHOTS).index('byRoot');
    /** @type {import('../types/index.js').Snapshot[]} */
    const all = await promisify(idx.getAll(IDBKeyRange.only(root)));
    if (!all.length) return null;
    return all.reduce((a, b) => (b.ts > a.ts ? b : a));
  }

  /**
   * @param {number} ts
   * @returns {Promise<import('../types/index.js').Snapshot | undefined>}
   */
  async get(ts) {
    const tx = this.db.transaction([SNAPSHOTS], 'readonly');
    return promisify(tx.objectStore(SNAPSHOTS).get(ts));
  }

  /**
   * The history without the heavy files field — for a list in the interface.
   * @param {string} root
   * @param {number} [limit]
   * @returns {Promise<import('../types/index.js').SnapshotMeta[]>}
   */
  async history(root, limit = 20) {
    const tx = this.db.transaction([SNAPSHOTS], 'readonly');
    const idx = tx.objectStore(SNAPSHOTS).index('byRoot');
    /** @type {import('../types/index.js').Snapshot[]} */
    const all = await promisify(idx.getAll(IDBKeyRange.only(root)));
    return all
      .sort((a, b) => b.ts - a.ts)
      .slice(0, limit)
      .map(({ ts, root: r, note, count, bytes }) => ({ ts, root: r, note, count, bytes }));
  }

  /**
   * Keep the N latest snapshots of a root. Snapshots are needed for
   * diffs and for working out "what changed yesterday", but unbounded
   * history is a leak: every snapshot weighs ~100 bytes per file.
   *
   * @param {string} root
   * @param {number} [keep]
   * @returns {Promise<number>} how many were removed
   */
  async prune(root, keep = 10) {
    const tx = this.db.transaction([SNAPSHOTS], 'readwrite');
    const store = tx.objectStore(SNAPSHOTS);
    /** @type {import('../types/index.js').Snapshot[]} */
    const all = await promisify(store.index('byRoot').getAll(IDBKeyRange.only(root)));
    const doomed = all.sort((a, b) => b.ts - a.ts).slice(keep);
    for (const s of doomed) store.delete(s.ts);
    await txDone(tx);
    return doomed.length;
  }

  /**
   * @param {string | null} [root]
   * @returns {Promise<void>}
   */
  async clear(root = null) {
    const tx = this.db.transaction([SNAPSHOTS], 'readwrite');
    const store = tx.objectStore(SNAPSHOTS);
    if (root == null) {
      store.clear();
    } else {
      /** @type {import('../types/index.js').Snapshot[]} */
      const all = await promisify(store.index('byRoot').getAll(IDBKeyRange.only(root)));
      for (const s of all) store.delete(s.ts);
    }
    await txDone(tx);
  }
}
