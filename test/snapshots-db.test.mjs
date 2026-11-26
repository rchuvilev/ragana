import { test } from 'node:test';
import assert from 'node:assert/strict';
import { IDBFactory, IDBKeyRange as KR } from 'fake-indexeddb';
import {
  SnapshotLog, SNAPSHOTS, makeSnapshot, snapshotToMap,
} from '../core/snapshots-db.mjs';
import { diffSnapshots, entry } from '../core/snapshot.mjs';

globalThis.IDBKeyRange = KR;

// Every test gets its own clean database, otherwise they see each other's state.
async function freshDb(name = 'db' + Math.random()) {
  const factory = new IDBFactory();
  return new Promise((res, rej) => {
    const req = factory.open(name, 1);
    req.onupgradeneeded = () => SnapshotLog.upgrade(req.result);
    req.onsuccess = () => res(new SnapshotLog(req.result));
    req.onerror = () => rej(req.error);
  });
}

/** @param {Array<[string, string, number?]>} rows */
const files = (...rows) =>
  new Map(rows.map(([p, h, s = 10]) => [p, entry(p, h, s)]));

test('makeSnapshot counts the files and the bytes', () => {
  const s = makeSnapshot('/docs', files(['a', 'H1', 100], ['b', 'H2', 50]));
  assert.equal(s.count, 2);
  assert.equal(s.bytes, 150);
  assert.equal(s.root, '/docs');
  assert.ok(s.ts > 0);
});

test('snapshotToMap — a lossless reverse conversion', () => {
  const orig = files(['a', 'H1'], ['b', 'H2']);
  const back = snapshotToMap(makeSnapshot('/d', orig));
  assert.deepEqual([...back.keys()].sort(), ['a', 'b']);
  assert.equal(back.get('a')?.hash, 'H1');
});

test('snapshotToMap(null) -> an empty Map', () => {
  assert.equal(snapshotToMap(null).size, 0);
});

test('put/latest — the most recent one comes back', async () => {
  const log = await freshDb();
  await log.put(makeSnapshot('/docs', files(['a', 'H1']), { ts: 1000 }));
  await log.put(makeSnapshot('/docs', files(['a', 'H2']), { ts: 2000 }));
  const got = await log.latest('/docs');
  assert.ok(got, 'the snapshot was found');
  assert.equal(got.ts, 2000);
  assert.equal(got.files.a?.hash, 'H2');
});

test('latest for an unknown root -> null', async () => {
  const log = await freshDb();
  assert.equal(await log.latest('/нет-такого'), null);
});

test('the roots are isolated from each other', async () => {
  const log = await freshDb();
  await log.put(makeSnapshot('/a', files(['x', 'H1']), { ts: 1 }));
  await log.put(makeSnapshot('/b', files(['y', 'H2']), { ts: 2 }));
  const a = await log.latest('/a');
  assert.ok(a);
  assert.equal(a.files.x?.hash, 'H1');
  assert.ok(!a.files.y, "somebody else's file did not leak in");
});

test('🟢 an end-to-end scenario: a snapshot -> a diff with the next one', async () => {
  const log = await freshDb();
  await log.put(makeSnapshot('/docs', files(['keep', 'A'], ['edit', 'B1'], ['gone', 'C']), { ts: 1 }));

  const prev = snapshotToMap(await log.latest('/docs'));
  const now = files(['keep', 'A'], ['edit', 'B2'], ['fresh', 'D']);
  const d = diffSnapshots(now, prev);

  assert.deepEqual(d.same, ['keep']);
  assert.deepEqual(d.changed, ['edit']);
  assert.deepEqual(d.added, ['fresh']);
  assert.deepEqual(d.removed, ['gone']);

  await log.put(makeSnapshot('/docs', now, { ts: 2 }));
  // a repeat diff against the new snapshot has to come back empty
  const d2 = diffSnapshots(now, snapshotToMap(await log.latest('/docs')));
  assert.equal(d2.added.length + d2.changed.length + d2.removed.length, 0,
    'after the snapshot is written the work must not repeat');
});

test('history: by descending ts and without the heavy files field', async () => {
  const log = await freshDb();
  for (let i = 1; i <= 5; i++) {
    await log.put(makeSnapshot('/docs', files(['a', 'H' + i]), { ts: i * 100 }));
  }
  const h = await log.history('/docs', 3);
  assert.deepEqual(h.map((/** @type {{ts: number}} */ x) => x.ts), [500, 400, 300]);
  assert.equal(/** @type {any} */ (h[0]).files, undefined, 'the list does not drag the snapshot content along');
  assert.equal(h[0]?.count, 1);
});

test('prune keeps the N latest', async () => {
  const log = await freshDb();
  for (let i = 1; i <= 8; i++) {
    await log.put(makeSnapshot('/docs', files(['a', 'H' + i]), { ts: i }));
  }
  const removed = await log.prune('/docs', 3);
  assert.equal(removed, 5);
  const h = await log.history('/docs', 99);
  assert.deepEqual(h.map((/** @type {{ts: number}} */ x) => x.ts), [8, 7, 6]);
  assert.equal((await log.latest('/docs'))?.ts, 8, 'the fresh one survived');
});

test('prune does not touch other roots', async () => {
  const log = await freshDb();
  for (let i = 1; i <= 5; i++) await log.put(makeSnapshot('/a', files(['x', 'H']), { ts: i }));
  await log.put(makeSnapshot('/b', files(['y', 'H']), { ts: 1 }));
  await log.prune('/a', 1);
  assert.equal((await log.history('/b', 9)).length, 1, "the other root's history is intact");
});

test('clear(root) clears only its own root', async () => {
  const log = await freshDb();
  await log.put(makeSnapshot('/a', files(['x', 'H']), { ts: 1 }));
  await log.put(makeSnapshot('/b', files(['y', 'H']), { ts: 2 }));
  await log.clear('/a');
  assert.equal(await log.latest('/a'), null);
  assert.ok(await log.latest('/b'), '/b was not touched');
});

// ---------- the search history in meta ----------

import { Store } from '../core/store.mjs';

/** A Store over a clean database: the tests must not see each other's state. */
async function freshStore() {
  return Store.open(new IDBFactory(), 'store' + Math.random());
}

test('🟢 the search history is saved and read back', async () => {
  const store = await freshStore();
  await store.setMeta('search:2026-11-25---10-00-00---000', {
    'какая франшиза': { 'полис.txt': 'Франшиза 300 евро' },
  });
  const rows = await store.listMeta('search:');
  assert.equal(rows.length, 1);
  assert.deepEqual(rows[0]?.value, {
    'какая франшиза': { 'полис.txt': 'Франшиза 300 евро' },
  });
});

test('🔴 the history comes back from NEWEST to oldest', async () => {
  // The keys contain a timestamp, so reverse lexicographic order equals
  // chronological. Without the sorting the user would see the oldest
  // search first.
  const store = await freshStore();
  for (const ts of ['10-00-00---000', '10-00-05---000', '09-59-00---000']) {
    await store.setMeta(`search:2026-11-25---${ts}`, { q: {} });
  }
  const rows = await store.listMeta('search:');
  assert.equal(rows.length, 3);
  assert.ok(rows[0]?.key.includes('10-00-05'), `the newest must come first: ${rows[0]?.key}`);
  assert.ok(rows[2]?.key.includes('09-59-00'), 'and the oldest last');
});

test('🔴 a prefix does NOT capture foreign meta records', async () => {
  // meta holds the vectors and the model as well — selecting the history
  // must not pick those up, otherwise a history export returns binary junk.
  const store = await freshStore();
  await store.setMeta('search:1', { a: {} });
  await store.setMeta('model', 'e5:384');
  await store.setMeta('other:1', { b: {} });

  const rows = await store.listMeta('search:');
  assert.equal(rows.length, 1);
  assert.equal(rows[0]?.key, 'search:1');
});

test('listMeta respects the limit', async () => {
  const store = await freshStore();
  for (let i = 0; i < 10; i++) {
    await store.setMeta(`search:${String(i).padStart(2, '0')}`, { q: {} });
  }
  assert.equal((await store.listMeta('search:', 3)).length, 3);
});

test('an empty history gives an empty list', async () => {
  const store = await freshStore();
  assert.deepEqual(await store.listMeta('search:'), []);
});
