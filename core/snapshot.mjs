// A filesystem snapshot: the tree structure plus a content hash for
// every file.
//
// WHY A HASH AND NOT mtime+size (replacing the earlier approach):
//   1. Android SAF/MTP and many file managers PRESERVE the source's
//      mtime when copying, so an edited file arrives with the old time
//      — the edit would never make it into reindexing.
//   2. A Chrome extension through the File System Access API reports a
//      lastModified that for some sources simply equals the READ time.
//   3. A move/rename judged by mtime looks like "deleted and created"
//      => re-embedding the whole file. By hash it is a free rename.
//
// THE PRICE IS MEASURED (test/hashbench.mjs, this Snapdragon 732G):
//   WebCrypto SHA-256 = 698 MB/s; 1 GB of documents = 1.4 s.
// Embedding ONE chunk takes 438 ms. That is, hashing a gigabyte costs
// less than 4 chunks. A pre-filter by mtime is not needed for
// CORRECTNESS; it is kept only as an optional accelerator (see
// fastSkip).

/**
 * The content hash. Returns a hex string.
 *
 * The subtle type is given STRUCTURALLY rather than as the DOM
 * SubtleCrypto: in Node it is webcrypto.subtle, in the browser
 * crypto.subtle, and their nominal types do not match even though both
 * can digest(). The core has to work in both.
 *
 * @param {{digest: (alg: string, data: any) => Promise<ArrayBuffer>}} subtle
 * @param {ArrayBufferView | ArrayBuffer} bytes
 * @returns {Promise<string>}
 */
export async function hashBytes(subtle, bytes) {
  const digest = await subtle.digest('SHA-256', bytes);
  const view = new Uint8Array(digest);
  let out = '';
  for (let i = 0; i < view.length; i++) {
    out += (view[i] ?? 0).toString(16).padStart(2, '0');
  }
  return out;
}

/**
 * A file's record in the snapshot.
 * mtime/size are stored NOT for comparison but to give fastSkip a
 * chance to skip hashing files that are obviously untouched.
 *
 * @param {string} path
 * @param {string} hash
 * @param {number} size
 * @param {number} [mtime]
 * @returns {import('../types/index.js').FileEntry}
 */
export function entry(path, hash, size, mtime = 0) {
  return { path, hash, size, mtime };
}

/**
 * Whether re-reading the file can be skipped.
 *
 * Applicable ONLY when both mtime AND size match: then the file almost
 * certainly has not changed, and we reuse the old hash. When mtime is
 * unreliable (i.e. changed for nothing) we simply recompute the hash
 * and see that it is the same — extra work, but NOT a lost change. The
 * asymmetry is deliberate: erring towards "check again" is safe,
 * erring towards "skip" is not.
 *
 * @param {{size: number, mtime: number}} now
 * @param {{hash?: string, size: number, mtime: number} | null | undefined} prev
 * @returns {boolean}
 */
export function fastSkip(now, prev) {
  return (
    prev != null &&
    prev.hash != null &&
    now.size === prev.size &&
    now.mtime !== 0 &&
    now.mtime === prev.mtime
  );
}

/**
 * Comparing two snapshots. The comparison key is the HASH, not time.
 *
 * renamed is singled out: the content is already indexed, and only the
 * path of the existing chunks has to be rewritten — with no
 * re-embedding.
 *
 * @param {Map<string, {hash: string, size: number}>} now
 * @param {Map<string, {hash: string, size: number}>} prev
 * @returns {import('../types/index.js').SnapshotDiff}
 */
export function diffSnapshots(now, prev) {
  /** @type {string[]} */ const added = [];
  /** @type {string[]} */ const changed = [];
  /** @type {string[]} */ const removed = [];
  /** @type {string[]} */ const same = [];
  /** @type {import('../types/index.js').Rename[]} */ const renamed = [];

  for (const [path, cur] of now) {
    const old = prev.get(path);
    if (!old) added.push(path);
    else if (old.hash !== cur.hash) changed.push(path);
    else same.push(path);
  }
  for (const path of prev.keys()) {
    if (!now.has(path)) removed.push(path);
  }

  // A rename: a path that vanished and one that appeared with THE SAME
  // hash. Hash -> a LIST of vanished paths, so that several identical
  // files do not collapse into a single match (duplicates in a folder
  // are normal).
  /** @type {Map<string, string[]>} */
  const goneByHash = new Map();
  for (const path of removed) {
    const old = prev.get(path);
    if (!old) continue;
    const pool = goneByHash.get(old.hash);
    if (pool) pool.push(path);
    else goneByHash.set(old.hash, [path]);
  }

  /** @type {string[]} */
  const stillAdded = [];
  for (const path of added) {
    const cur = now.get(path);
    const pool = cur ? goneByHash.get(cur.hash) : undefined;
    const from = pool && pool.length ? pool.shift() : undefined;
    if (cur && from !== undefined) {
      renamed.push({ from, to: path, hash: cur.hash });
    } else {
      stillAdded.push(path);
    }
  }
  const renamedFrom = new Set(renamed.map((r) => r.from));

  return {
    added: stillAdded,
    changed,
    removed: removed.filter((p) => !renamedFrom.has(p)),
    renamed,
    same,
  };
}

/**
 * @param {import('../types/index.js').SnapshotDiff} d
 * @returns {boolean}
 */
export function hasWork(d) {
  return (
    d.added.length + d.changed.length + d.removed.length + d.renamed.length > 0
  );
}

/**
 * Old chunks due for deletion (changed + removed, NOT renamed).
 * @param {import('../types/index.js').SnapshotDiff} d
 * @returns {string[]}
 */
export function pathsToPurge(d) {
  return [...d.changed, ...d.removed];
}

/**
 * Files that require reading and embedding.
 * @param {import('../types/index.js').SnapshotDiff} d
 * @returns {string[]}
 */
export function pathsToIngest(d) {
  return [...d.added, ...d.changed];
}

/**
 * @param {import('../types/index.js').SnapshotDiff} d
 * @returns {string}
 */
export function describe(d) {
  if (!hasWork(d)) return `up to date: ${d.same.length} files`;
  const p = [];
  if (d.added.length) p.push(`new ${d.added.length}`);
  if (d.changed.length) p.push(`changed ${d.changed.length}`);
  if (d.renamed.length) p.push(`moved ${d.renamed.length}`);
  if (d.removed.length) p.push(`removed ${d.removed.length}`);
  return `${p.join(', ')} (unchanged ${d.same.length})`;
}
