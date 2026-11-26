import { test } from 'node:test';
import assert from 'node:assert/strict';
import { IDBFactory, IDBKeyRange as KR } from 'fake-indexeddb';
import { EmbedCache, withEmbedCache } from '../core/embed-cache.mjs';
import { memoryKv, indexedDbKv } from '../core/kv.mjs';

globalThis.IDBKeyRange = KR;

/** @param {number} seed @param {number} [dim] */
const vec = (seed, dim = 4) =>
  Float32Array.from({ length: dim }, (_, i) => (seed + i) / 10);

/** @type {Array<[string, () => Promise<import('../core/kv.mjs').KvStore>]>} */
const stores = [
  ['memory', async () => memoryKv()],
  ['indexeddb', async () => indexedDbKv(new IDBFactory(), 'e' + Math.random())],
];

for (const [name, make] of stores) {
  test(`[${name}] a miss, then a hit`, async () => {
    const c = new EmbedCache(await make(), 'e5', 4);
    assert.equal(await c.get('текст'), null);
    await c.put('текст', vec(1));
    const got = await c.get('текст');
    assert.ok(got);
    assert.deepEqual(Array.from(got), Array.from(vec(1)));
  });

  test(`[${name}] 🔴 changing the model INVALIDATES the cache`, async () => {
    // Otherwise vectors from different spaces would land in one index
    // and break ranking SILENTLY — the failure would go unnoticed.
    const kv = await make();
    const a = new EmbedCache(kv, 'e5-small', 4);
    await a.put('текст', vec(1));
    assert.ok(await a.get('текст'));

    const b = new EmbedCache(kv, 'e5-large', 4);
    assert.equal(await b.get('текст'), null);
  });

  test(`[${name}] changing the dimensionality invalidates it too`, async () => {
    const kv = await make();
    const a = new EmbedCache(kv, 'e5', 4);
    await a.put('текст', vec(1));
    const b = new EmbedCache(kv, 'e5', 384);
    assert.equal(await b.get('текст'), null);
  });

  test(`[${name}] the data survives a recreation`, async () => {
    const kv = await make();
    const a = new EmbedCache(kv, 'e5', 4);
    await a.put('устойчивый', vec(7));

    const b = new EmbedCache(kv, 'e5', 4);
    const got = await b.get('устойчивый');
    assert.ok(got);
    assert.deepEqual(Array.from(got), Array.from(vec(7)));
  });

  test(`[${name}] the statistics count the hits`, async () => {
    const c = new EmbedCache(await make(), 'e5', 4);
    await c.get('нет');
    await c.put('есть', vec(1));
    await c.get('есть');
    await c.get('есть');
    const s = c.stats();
    assert.equal(s.hits, 2);
    assert.equal(s.misses, 1);
    assert.ok(Math.abs(s.hitRate - 2 / 3) < 1e-6);
  });

  test(`[${name}] prune evicts the least used entries`, async () => {
    const c = new EmbedCache(await make(), 'e5', 4);
    for (let i = 0; i < 10; i++) await c.put(`t${i}`, vec(i));
    await c.get('t5'); await c.get('t5'); await c.get('t7');

    const removed = await c.prune(3);
    assert.equal(removed, 7);
    // The frequently used one has to survive
    assert.ok(await c.get('t5'), 't5 was evicted even though it was used the most');
  });

  test(`[${name}] prune does nothing while the limit is not reached`, async () => {
    const c = new EmbedCache(await make(), 'e5', 4);
    await c.put('a', vec(1));
    assert.equal(await c.prune(100), 0);
    assert.ok(await c.get('a'));
  });

  test(`[${name}] 🟢 withEmbedCache calls the model ONLY for misses`, async () => {
    const c = new EmbedCache(await make(), 'e5', 4);
    /** @type {string[][]} */
    const seen = [];
    const base = {
      dim: 4,
      /** @param {string[]} texts */
      async embed(texts) {
        seen.push([...texts]);
        return texts.map((_, i) => vec(i));
      },
    };
    const w = withEmbedCache(base, c);

    await w.embed(['a', 'b']);
    assert.deepEqual(seen[0], ['a', 'b']);

    // Both are known — the model must not be called at all
    await w.embed(['a', 'b']);
    assert.equal(seen.length, 1, 'the model was called on known texts');

    // Mixed: the model gets ONLY what is new, the batch stays dense
    await w.embed(['a', 'c', 'b', 'd']);
    assert.deepEqual(seen[1], ['c', 'd']);
  });

  test(`[${name}] 🟢 withEmbedCache preserves the ORDER`, async () => {
    const c = new EmbedCache(await make(), 'e5', 4);
    const base = {
      dim: 4,
      /** @param {string[]} texts */
      async embed(texts) {
        return texts.map((t) => Float32Array.from([t.charCodeAt(0), 0, 0, 0]));
      },
    };
    const w = withEmbedCache(base, c);
    await w.embed(['b']);
    const out = await w.embed(['a', 'b', 'c']);
    assert.deepEqual(out.map((v) => v[0]), [97, 98, 99]);
  });

  test(`[${name}] empty input does not crash`, async () => {
    const c = new EmbedCache(await make(), 'e5', 4);
    const w = withEmbedCache({ dim: 4, embed: async () => [] }, c);
    assert.deepEqual(await w.embed([]), []);
  });

  test(`[${name}] clear wipes it`, async () => {
    const c = new EmbedCache(await make(), 'e5', 4);
    await c.put('a', vec(1));
    await c.clear();
    assert.equal(await c.get('a'), null);
  });
}

test('🔴 the vectors do not get mixed up between texts', async () => {
  // A key collision would hand back somebody else's vector — a failure
  // that would show up as inexplicably bad ranking.
  const c = new EmbedCache(memoryKv(), 'e5', 4);
  await c.put('первый', vec(1));
  await c.put('второй', vec(9));
  const a = await c.get('первый');
  const b = await c.get('второй');
  assert.ok(a && b);
  assert.notDeepEqual(Array.from(a), Array.from(b));
  assert.deepEqual(Array.from(a), Array.from(vec(1)));
});
