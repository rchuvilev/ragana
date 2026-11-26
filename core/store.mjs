// Persistence on top of IndexedDB — the only storage available THE
// SAME WAY in an Android WebView, in an MV3 extension's service worker
// and (through a polyfill) in Node. OPFS was ruled out precisely
// because an extension does not have it.
//
// ONE database with several stores — not several databases: IndexedDB
// cannot run a transaction across two databases, so "the snapshot is
// written" and "the chunks are updated" would not be atomic. A WebView
// killed in the background (routine on Android) would leave a snapshot
// claiming the files are indexed while there are no chunks.
//
// The schema:
//   files     — path -> hash, size, format, parser version, chunk count
//   chunks    — the chunk's text plus the citation coordinates (byPath index)
//   snapshots — the tree's state history by timestamp (see snapshots-db.mjs)
//   meta      — the vector matrix in a single record
//
// The matrix is written as ONE record rather than a row per vector:
// 5000 separate put() calls to IndexedDB on a phone cost seconds, one
// ArrayBuffer milliseconds.

import { SnapshotLog } from './snapshots-db.mjs';

const DB_NAME = 'ragbox';
const DB_VERSION = 1;

/**
 * @param {IDBFactory} factory
 * @param {string} [name]
 * @returns {Promise<IDBDatabase>}
 */
export function openDB(factory, name = DB_NAME) {
  return new Promise((resolve, reject) => {
    const req = factory.open(name, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains('files')) {
        db.createObjectStore('files', { keyPath: 'path' });
      }
      if (!db.objectStoreNames.contains('chunks')) {
        const s = db.createObjectStore('chunks', { keyPath: 'id' });
        s.createIndex('byPath', 'path', { unique: false });
      }
      if (!db.objectStoreNames.contains('meta')) {
        db.createObjectStore('meta', { keyPath: 'key' });
      }
      SnapshotLog.upgrade(db);
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

// An IDBRequest finishes with onsuccess, an IDBTransaction with
// oncomplete. Waiting for a transaction through promisify would hang
// forever (the defect was found by a test in snapshots-db.mjs and fixed
// here pre-emptively).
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

export class Store {
  /** @param {IDBDatabase} db */
  constructor(db) {
    this.db = db;
    this.snapshots = new SnapshotLog(db);
  }

  /**
   * @param {IDBFactory} factory
   * @param {string} [name]
   * @returns {Promise<Store>}
   */
  static async open(factory, name = DB_NAME) {
    return new Store(await openDB(factory, name));
  }

  /**
   * @param {string[]} names
   * @param {IDBTransactionMode} mode
   * @returns {IDBTransaction}
   */
  _tx(names, mode) {
    return this.db.transaction(names, mode);
  }

  /**
   * Every known file.
   * @returns {Promise<Map<string, import('../types/index.js').FileEntry>>}
   */
  async allFiles() {
    const tx = this._tx(['files'], 'readonly');
    /** @type {import('../types/index.js').FileEntry[]} */
    const rows = await promisify(tx.objectStore('files').getAll());
    /** @type {Map<string, import('../types/index.js').FileEntry>} */
    const map = new Map();
    for (const r of rows) map.set(r.path, r);
    return map;
  }

  /**
   * @param {import('../types/index.js').FileEntry} rec
   * @returns {Promise<void>}
   */
  async putFile(rec) {
    const tx = this._tx(['files'], 'readwrite');
    tx.objectStore('files').put(rec);
    await txDone(tx);
  }

  /**
   * Deletes a file and ALL of its chunks in one transaction.
   * A partial deletion would leave citations from a document that no
   * longer exists.
   * @param {string} path
   * @returns {Promise<number>} how many chunks were deleted
   */
  async deleteFile(path) {
    const tx = this._tx(['files', 'chunks'], 'readwrite');
    const chunks = tx.objectStore('chunks');
    const keys = await promisify(
      chunks.index('byPath').getAllKeys(IDBKeyRange.only(path)),
    );
    for (const k of keys) chunks.delete(k);
    tx.objectStore('files').delete(path);
    await txDone(tx);
    return keys.length;
  }

  /**
   * A rename with no re-embedding: only the chunks' path changes.
   * @param {string} from
   * @param {string} to
   * @returns {Promise<number>} how many chunks were re-bound
   */
  async renameFile(from, to) {
    const tx = this._tx(['files', 'chunks'], 'readwrite');
    const files = tx.objectStore('files');
    const chunks = tx.objectStore('chunks');
    /** @type {import('../types/index.js').FileEntry | undefined} */
    const rec = await promisify(files.get(from));
    if (!rec) {
      await txDone(tx);
      return 0;
    }
    /** @type {import('../types/index.js').Chunk[]} */
    const list = await promisify(
      chunks.index('byPath').getAll(IDBKeyRange.only(from)),
    );
    for (const c of list) {
      chunks.delete(c.id);
      chunks.put({ ...c, path: to });
    }
    files.delete(from);
    files.put({ ...rec, path: to });
    await txDone(tx);
    return list.length;
  }

  /**
   * @param {import('../types/index.js').Chunk[]} list
   * @returns {Promise<void>}
   */
  async putChunks(list) {
    const tx = this._tx(['chunks'], 'readwrite');
    const s = tx.objectStore('chunks');
    for (const c of list) s.put(c);
    await txDone(tx);
  }

  /**
   * @param {string[]} ids
   * @returns {Promise<Array<import('../types/index.js').Chunk | undefined>>}
   */
  async getChunks(ids) {
    const tx = this._tx(['chunks'], 'readonly');
    const s = tx.objectStore('chunks');
    return Promise.all(ids.map((id) => promisify(s.get(id))));
  }

  /**
   * @param {string} path
   * @returns {Promise<import('../types/index.js').Chunk[]>}
   */
  async chunksOf(path) {
    const tx = this._tx(['chunks'], 'readonly');
    return promisify(
      tx.objectStore('chunks').index('byPath').getAll(IDBKeyRange.only(path)),
    );
  }

  /** @returns {Promise<number>} */
  async countChunks() {
    const tx = this._tx(['chunks'], 'readonly');
    return promisify(tx.objectStore('chunks').count());
  }

  /**
   * The vector matrix — in a single record.
   * @param {import('../types/index.js').SerializedVectors} serialized
   * @returns {Promise<void>}
   */
  async saveVectors(serialized) {
    const tx = this._tx(['meta'], 'readwrite');
    tx.objectStore('meta').put({ key: 'vectors', value: serialized });
    await txDone(tx);
  }

  /** @returns {Promise<import('../types/index.js').SerializedVectors | null>} */
  /**
   * An arbitrary record in meta — used for the search history.
   *
   * In the binary the history is written as files into searches/, but
   * in the browser the folder is READ-ONLY, so the history lives here.
   *
   * @param {string} key
   * @param {unknown} value
   * @returns {Promise<void>}
   */
  async setMeta(key, value) {
    const tx = this._tx(['meta'], 'readwrite');
    tx.objectStore('meta').put({ key, value });
    await txDone(tx);
  }

  /**
   * Every meta record with the given prefix, by descending key.
   *
   * History keys contain a timestamp, so reverse lexicographic order
   * equals newest to oldest.
   *
   * @param {string} prefix
   * @param {number} [limit]
   * @returns {Promise<Array<{key: string, value: unknown}>>}
   */
  async listMeta(prefix, limit = 50) {
    const tx = this._tx(['meta'], 'readonly');
    /** @type {Array<{key: string, value: unknown}>} */
    const rows = await promisify(tx.objectStore('meta').getAll(
      IDBKeyRange.bound(prefix, prefix + '\uffff'),
    ));
    return rows
      .sort((a, b) => b.key.localeCompare(a.key))
      .slice(0, limit);
  }

  async loadVectors() {
    const tx = this._tx(['meta'], 'readonly');
    /** @type {{key: string, value: import('../types/index.js').SerializedVectors} | undefined} */
    const row = await promisify(tx.objectStore('meta').get('vectors'));
    return row ? row.value : null;
  }

  /** @returns {Promise<void>} */
  async clear() {
    const tx = this._tx(['files', 'chunks', 'meta'], 'readwrite');
    tx.objectStore('files').clear();
    tx.objectStore('chunks').clear();
    tx.objectStore('meta').clear();
    await txDone(tx);
  }
}
