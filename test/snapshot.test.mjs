import { test } from 'node:test';
import assert from 'node:assert/strict';
import { webcrypto } from 'node:crypto';
import {
  hashBytes, entry, fastSkip, diffSnapshots,
  hasWork, pathsToPurge, pathsToIngest, describe,
} from '../core/snapshot.mjs';

/** @param {Array<[string, string, number?]>} rows */
const snap = (...rows) => new Map(rows.map(([p, h, s = 10]) => [p, entry(p, h, s)]));

test('hashBytes: the same input -> the same hash, a different one -> different', async () => {
  const a = await hashBytes(webcrypto.subtle, new TextEncoder().encode('привет'));
  const b = await hashBytes(webcrypto.subtle, new TextEncoder().encode('привет'));
  const c = await hashBytes(webcrypto.subtle, new TextEncoder().encode('привет!'));
  assert.equal(a, b);
  assert.notEqual(a, c);
  assert.match(a, /^[0-9a-f]{64}$/, 'exactly 64 hex characters');
});

test('hashBytes: an empty file does not break it', async () => {
  const h = await hashBytes(webcrypto.subtle, new Uint8Array(0));
  assert.match(h, /^[0-9a-f]{64}$/);
});

test('a new file', () => {
  const d = diffSnapshots(snap(['a', 'H1']), new Map());
  assert.deepEqual(d.added, ['a']);
  assert.equal(hasWork(d), true);
});

test('a changed file is detected BY HASH', () => {
  const d = diffSnapshots(snap(['a', 'H2']), snap(['a', 'H1']));
  assert.deepEqual(d.changed, ['a']);
  assert.deepEqual(d.added, []);
});

test('a matching hash means no work, even when mtime drifted', () => {
  const now = new Map([['a', { path: 'a', hash: 'H1', size: 10, mtime: 999 }]]);
  const prev = new Map([['a', { path: 'a', hash: 'H1', size: 10, mtime: 1 }]]);
  const d = diffSnapshots(now, prev);
  assert.deepEqual(d.same, ['a']);
  assert.equal(hasWork(d), false, 'mtime takes NO part in the decision');
});

test('a removed file', () => {
  const d = diffSnapshots(new Map(), snap(['a', 'H1']));
  assert.deepEqual(d.removed, ['a']);
  assert.deepEqual(pathsToPurge(d), ['a']);
});

test('a rename is recognised and does NOT require re-embedding', () => {
  const d = diffSnapshots(snap(['new/a.txt', 'H1']), snap(['old/a.txt', 'H1']));
  assert.deepEqual(d.renamed, [{ from: 'old/a.txt', to: 'new/a.txt', hash: 'H1' }]);
  assert.deepEqual(d.added, [], 'not counted as new');
  assert.deepEqual(d.removed, [], 'not counted as removed');
  assert.deepEqual(pathsToIngest(d), [], 'no embedding needed');
});

test('two files with IDENTICAL content do not collapse', () => {
  // duplicates are routine in a documents folder; a naive hash->path
  // mapping would match both renames into one and lose a file
  const d = diffSnapshots(snap(['x1', 'H'], ['x2', 'H']), snap(['y1', 'H'], ['y2', 'H']));
  assert.equal(d.renamed.length, 2);
  assert.deepEqual(d.added, []);
  assert.deepEqual(d.removed, []);
});

test('a rename plus a new file with the same hash at once', () => {
  // one vanished, two appeared with the same hash: one rename, one new
  const d = diffSnapshots(snap(['a', 'H'], ['b', 'H']), snap(['c', 'H']));
  assert.equal(d.renamed.length, 1);
  assert.equal(d.added.length, 1);
  assert.deepEqual(d.removed, []);
});

test('a changed file lands in BOTH purge AND ingest', () => {
  const d = diffSnapshots(snap(['a', 'H2']), snap(['a', 'H1']));
  assert.ok(pathsToPurge(d).includes('a'), 'the old chunks have to go');
  assert.ok(pathsToIngest(d).includes('a'), 'and be parsed again');
});

test('empty snapshots on both sides', () => {
  const d = diffSnapshots(new Map(), new Map());
  assert.equal(hasWork(d), false);
  assert.match(describe(d), /up to date: 0/);
});

test('a mixed scenario', () => {
  const d = diffSnapshots(
    snap(['keep', 'A'], ['edit', 'B2'], ['fresh', 'C'], ['moved/f', 'D']),
    snap(['keep', 'A'], ['edit', 'B1'], ['gone', 'E'], ['orig/f', 'D']),
  );
  assert.deepEqual(d.same, ['keep']);
  assert.deepEqual(d.changed, ['edit']);
  assert.deepEqual(d.added, ['fresh']);
  assert.deepEqual(d.removed, ['gone']);
  assert.equal(d.renamed.length, 1);
  assert.match(describe(d), /new 1.*changed 1.*moved 1.*removed 1/s);
});

test('fastSkip allows a skip only when both mtime AND size match', () => {
  const prev = { hash: 'H', size: 10, mtime: 100 };
  assert.equal(fastSkip({ size: 10, mtime: 100 }, prev), true);
  assert.equal(fastSkip({ size: 11, mtime: 100 }, prev), false, 'a different size');
  assert.equal(fastSkip({ size: 10, mtime: 101 }, prev), false, 'a different time');
  assert.equal(fastSkip({ size: 10, mtime: 0 }, prev), false, 'mtime is unavailable');
  assert.equal(fastSkip({ size: 10, mtime: 100 }, null), false, 'there is no previous entry');
  assert.equal(fastSkip({ size: 10, mtime: 100 }, { size: 10, mtime: 100 }), false,
    'no previous hash — there is nothing to reuse');
});
