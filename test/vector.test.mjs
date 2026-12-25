import { test } from 'node:test';
import assert from 'node:assert/strict';
import { VectorStore, normalize, DIM } from '../src/core/vector.mjs';

/** @param {number} seed */
const rnd = (seed) => {
  let s = seed;
  return () => ((s = (s * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff) * 2 - 1;
};
/**
 * @param {number} seed
 * @param {number} [dim]
 */
const vec = (seed, dim = DIM) => {
  const r = rnd(seed);
  return Float32Array.from({ length: dim }, r);
};

test('normalize gives unit length', () => {
  const v = normalize(Float32Array.from([3, 4]));
  assert.ok(Math.abs(Math.hypot(v[0] ?? 0, v[1] ?? 0) - 1) < 1e-6);
});

test('normalize does not divide by zero', () => {
  const v = normalize(new Float32Array(4));
  assert.ok(v.every((x) => x === 0), 'a zero vector stays zero');
});

test('the search finds the vector itself first with a score of ~1', () => {
  const vs = new VectorStore(8);
  for (let i = 0; i < 20; i++) vs.add(`d${i}`, vec(i + 1, 8));
  const target = vec(7, 8);
  const hits = vs.search(target, 3);
  const top = hits[0];
  assert.ok(top, 'the result is not empty');
  assert.equal(top.id, 'd6');
  assert.ok(top.score > 0.999, `score=${top.score}`);
});

test('the results are sorted descending', () => {
  const vs = new VectorStore(8);
  for (let i = 0; i < 30; i++) vs.add(`d${i}`, vec(i + 1, 8));
  const hits = vs.search(vec(3, 8), 5);
  for (let i = 1; i < hits.length; i++) {
    const prev = hits[i - 1], cur = hits[i];
    assert.ok(prev && cur && prev.score >= cur.score, 'the order is broken');
  }
});

test('a k larger than the index does not crash', () => {
  const vs = new VectorStore(4);
  vs.add('a', vec(1, 4));
  assert.equal(vs.search(vec(1, 4), 10).length, 1);
});

test('a search in an empty index returns []', () => {
  assert.deepEqual(new VectorStore(4).search(vec(1, 4), 5), []);
});

test('growing the capacity preserves what was added before', () => {
  const vs = new VectorStore(4, 1);
  for (let i = 0; i < 50; i++) vs.add(`d${i}`, vec(i + 1, 4));
  assert.equal(vs.size, 50);
  // the first one added is still found
  assert.equal(vs.search(vec(1, 4), 1)[0]?.id, 'd0');
});

test('removeWhere deletes and keeps the rest FINDABLE', () => {
  const vs = new VectorStore(8);
  for (let i = 0; i < 10; i++) vs.add(`f${i % 2}:${i}`, vec(i + 1, 8));
  const removed = vs.removeWhere((id) => id.startsWith('f0:'));
  assert.equal(removed, 5);
  assert.equal(vs.size, 5);
  // a positive control: the surviving vector is ACTUALLY searchable
  // and not merely listed in ids — the copyWithin shift could corrupt data
  const hit = vs.search(vec(2, 8), 1)[0];
  assert.ok(hit, 'something is found after compaction');
  assert.equal(hit.id, 'f1:1');
  assert.ok(hit.score > 0.999, `after compaction score=${hit.score}`);
  assert.ok(!vs.ids.some((id) => id.startsWith('f0:')));
});

test('removeWhere with no matches touches nothing', () => {
  const vs = new VectorStore(4);
  vs.add('a', vec(1, 4));
  assert.equal(vs.removeWhere(() => false), 0);
  assert.equal(vs.size, 1);
});

test('removeWhere that deletes everything leaves a working index', () => {
  const vs = new VectorStore(4);
  for (let i = 0; i < 5; i++) vs.add(`x${i}`, vec(i + 1, 4));
  assert.equal(vs.removeWhere(() => true), 5);
  assert.equal(vs.size, 0);
  assert.deepEqual(vs.search(vec(1, 4), 3), []);
  vs.add('new', vec(9, 4)); // the index stays usable
  assert.equal(vs.size, 1);
});

test('serialize/deserialize — a full round trip', () => {
  const vs = new VectorStore(8);
  for (let i = 0; i < 12; i++) vs.add(`d${i}`, vec(i + 1, 8));
  const back = VectorStore.deserialize(vs.serialize());
  assert.equal(back.size, vs.size);
  assert.deepEqual(back.ids, vs.ids);
  const a = vs.search(vec(5, 8), 3);
  const b = back.search(vec(5, 8), 3);
  assert.deepEqual(b.map((h) => h.id), a.map((h) => h.id));
  assert.ok(Math.abs((a[0]?.score ?? 0) - (b[0]?.score ?? 0)) < 1e-6);
});

test("serialize does not drag the buffer's unused tail along", () => {
  const vs = new VectorStore(4, 512);
  vs.add('a', vec(1, 4));
  assert.equal(vs.serialize().data.length, 4, 'only size*dim is dumped');
});

test('a wrong dimensionality is an explicit error', () => {
  const vs = new VectorStore(8);
  assert.throws(() => vs.add('a', new Float32Array(7)), /dimensionality/);
});
