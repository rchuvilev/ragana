// A key-value storage contract across different platforms.
//
// WHY. The cache and cooccurrence modules are pure logic, yet both were
// tied to bun:sqlite, which does not exist in a browser. The
// abstraction lets the logic be written once: Bun substitutes SQLite,
// the browser IndexedDB.
//
// The contract is deliberately narrow: get / set / delete / iterate by
// prefix. Full SQL in the browser would have to be emulated (wa-sqlite,
// 2.2 MB, requires OPFS, which is unavailable in an extension) — while
// this minimum is exactly what our tasks need.

/**
 * @typedef {object} KvStore
 * @property {(key: string) => Promise<Uint8Array | null>} get
 * @property {(key: string, value: Uint8Array) => Promise<void>} set
 * @property {(key: string) => Promise<void>} delete
 * @property {(prefix: string) => AsyncIterable<[string, Uint8Array]>} scan
 * @property {(prefix?: string) => Promise<number>} count
 * @property {(prefix?: string) => Promise<void>} clear
 * @property {() => Promise<void>} [close]
 */

/**
 * In-memory storage.
 *
 * Needed not only for tests: in the browser the index can be kept
 * entirely in memory for the session and flushed to IndexedDB in one
 * batch — that avoids thousands of small transactions, each of which
 * costs milliseconds on a phone.
 *
 * @returns {KvStore}
 */
export function memoryKv() {
  /** @type {Map<string, Uint8Array>} */
  const data = new Map();

  return {
    async get(key) {
      return data.get(key) ?? null;
    },
    async set(key, value) {
      data.set(key, value);
    },
    async delete(key) {
      data.delete(key);
    },
    async *scan(prefix) {
      // A copy of the keys: the caller may delete while walking, and
      // mutating a Map during iteration is undefined behaviour.
      for (const key of [...data.keys()]) {
        if (!key.startsWith(prefix)) continue;
        const value = data.get(key);
        if (value) yield [key, value];
      }
    },
    async count(prefix = '') {
      if (prefix === '') return data.size;
      let n = 0;
      for (const key of data.keys()) if (key.startsWith(prefix)) n++;
      return n;
    },
    async clear(prefix = '') {
      if (prefix === '') {
        data.clear();
        return;
      }
      for (const key of [...data.keys()]) {
        if (key.startsWith(prefix)) data.delete(key);
      }
    },
  };
}

/**
 * Storage on top of IndexedDB — the only one available the same way in
 * a browser, in an Android WebView and in an extension's service
 * worker.
 *
 * @param {IDBFactory} factory
 * @param {string} [dbName]
 * @param {string} [storeName]
 * @returns {Promise<KvStore>}
 */
export async function indexedDbKv(factory, dbName = 'ragana-kv', storeName = 'kv') {
  /** @type {IDBDatabase} */
  const db = await new Promise((resolve, reject) => {
    const req = factory.open(dbName, 1);
    req.onupgradeneeded = () => {
      const d = req.result;
      if (!d.objectStoreNames.contains(storeName)) d.createObjectStore(storeName);
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });

  /**
   * @template T
   * @param {IDBRequest<T>} req
   * @returns {Promise<T>}
   */
  const wait = (req) => new Promise((res, rej) => {
    req.onsuccess = () => res(req.result);
    req.onerror = () => rej(req.error);
  });

  // An IDBTransaction finishes with oncomplete, NOT onsuccess —
  // waiting on onsuccess would hang forever (this defect has already
  // been caught by a test in
  // core/snapshots-db.mjs).
  /** @param {IDBTransaction} tx */
  const txDone = (tx) => new Promise((res, rej) => {
    tx.oncomplete = () => res(undefined);
    tx.onerror = () => rej(tx.error);
    tx.onabort = () => rej(tx.error ?? new Error('transaction aborted'));
  });

  return {
    async get(key) {
      const tx = db.transaction([storeName], 'readonly');
      const v = await wait(tx.objectStore(storeName).get(key));
      return v instanceof Uint8Array ? v : (v ? new Uint8Array(v) : null);
    },
    async set(key, value) {
      const tx = db.transaction([storeName], 'readwrite');
      tx.objectStore(storeName).put(value, key);
      await txDone(tx);
    },
    async delete(key) {
      const tx = db.transaction([storeName], 'readwrite');
      tx.objectStore(storeName).delete(key);
      await txDone(tx);
    },
    async *scan(prefix) {
      const tx = db.transaction([storeName], 'readonly');
      const store = tx.objectStore(storeName);
      // A range by prefix: '\uffff' is the highest code, so the upper
      // bound covers every key that starts this way.
      const range = prefix
        ? IDBKeyRange.bound(prefix, prefix + '\uffff')
        : undefined;
      /** @type {IDBValidKey[]} */
      const keys = await wait(store.getAllKeys(range));
      /** @type {any[]} */
      const values = await wait(store.getAll(range));
      for (let i = 0; i < keys.length; i++) {
        const v = values[i];
        if (v) yield [String(keys[i]), v instanceof Uint8Array ? v : new Uint8Array(v)];
      }
    },
    async count(prefix = '') {
      const tx = db.transaction([storeName], 'readonly');
      const range = prefix
        ? IDBKeyRange.bound(prefix, prefix + '\uffff')
        : undefined;
      return wait(tx.objectStore(storeName).count(range));
    },
    async clear(prefix = '') {
      const tx = db.transaction([storeName], 'readwrite');
      const store = tx.objectStore(storeName);
      if (prefix === '') {
        store.clear();
      } else {
        const keys = await wait(store.getAllKeys(
          IDBKeyRange.bound(prefix, prefix + '\uffff'),
        ));
        for (const k of keys) store.delete(k);
      }
      await txDone(tx);
    },
    async close() {
      db.close();
    },
  };
}

// --- helpers for typed values ---

/**
 * @param {Float32Array} vec
 * @returns {Uint8Array}
 */
export function packVector(vec) {
  return new Uint8Array(vec.buffer, vec.byteOffset, vec.byteLength);
}

/**
 * @param {Uint8Array} bytes
 * @returns {Float32Array}
 */
export function unpackVector(bytes) {
  // A copy and not a view: the original buffer may be reused by the
  // storage, and then the vector would silently be corrupted.
  const copy = new Uint8Array(bytes);
  return new Float32Array(copy.buffer, 0, copy.byteLength / 4);
}

/**
 * @param {unknown} value
 * @returns {Uint8Array}
 */
export function packJson(value) {
  return new TextEncoder().encode(JSON.stringify(value));
}

/**
 * @param {Uint8Array} bytes
 * @returns {unknown}
 */
export function unpackJson(bytes) {
  return JSON.parse(new TextDecoder().decode(bytes));
}
