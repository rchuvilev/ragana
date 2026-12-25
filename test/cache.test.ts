import { test, expect } from 'bun:test';
import { EmbeddingCache, withCache } from '../src/cli/cache.ts';
import { unlinkSync } from 'node:fs';

const tmpDb = () => `/tmp/ragana-cache-${Math.random().toString(36).slice(2)}.sqlite`;

const vec = (seed: number, dim = 4) =>
  Float32Array.from({ length: dim }, (_, i) => (seed + i) / 10);

test('a miss, then a hit', () => {
  const f = tmpDb();
  const c = new EmbeddingCache(f, 'e5', 4);
  expect(c.get('текст')).toBeNull();
  c.put('текст', vec(1));
  const got = c.get('текст');
  expect(got).not.toBeNull();
  expect(Array.from(got!)).toEqual(Array.from(vec(1)));
  c.close(); unlinkSync(f);
});

test('🔴 changing the model INVALIDATES the cache', () => {
  // Without this, vectors from different spaces would land in one index
  // and quietly break ranking — the failure would go unnoticed.
  const f = tmpDb();
  const a = new EmbeddingCache(f, 'e5-small', 4);
  a.put('текст', vec(1));
  expect(a.get('текст')).not.toBeNull();
  a.close();

  const b = new EmbeddingCache(f, 'e5-large', 4);
  expect(b.get('текст')).toBeNull();
  b.close(); unlinkSync(f);
});

test('changing the dimensionality invalidates it too', () => {
  const f = tmpDb();
  const a = new EmbeddingCache(f, 'e5', 4);
  a.put('текст', vec(1));
  a.close();
  const b = new EmbeddingCache(f, 'e5', 384);
  expect(b.get('текст')).toBeNull();
  b.close(); unlinkSync(f);
});

test('the cache survives the process closing', () => {
  const f = tmpDb();
  const a = new EmbeddingCache(f, 'e5', 4);
  a.put('устойчивый', vec(7));
  a.close();

  const b = new EmbeddingCache(f, 'e5', 4);
  expect(Array.from(b.get('устойчивый')!)).toEqual(Array.from(vec(7)));
  b.close(); unlinkSync(f);
});

test('the statistics count the hits', () => {
  const f = tmpDb();
  const c = new EmbeddingCache(f, 'e5', 4);
  c.get('нет');          // a miss
  c.put('есть', vec(1));
  c.get('есть');         // a hit
  c.get('есть');         // a hit
  const s = c.getStats();
  expect(s.hits).toBe(2);
  expect(s.misses).toBe(1);
  expect(s.hitRate).toBeCloseTo(2 / 3, 3);
  c.close(); unlinkSync(f);
});

test('prune evicts the least used entries', () => {
  const f = tmpDb();
  const c = new EmbeddingCache(f, 'e5', 4);
  for (let i = 0; i < 10; i++) c.put(`t${i}`, vec(i));
  // raise the frequency of two of them
  c.get('t5'); c.get('t5'); c.get('t7');
  const removed = c.prune(3);
  expect(removed).toBe(7);
  // the frequently used ones have to survive
  expect(c.get('t5')).not.toBeNull();
  c.close(); unlinkSync(f);
});

test('prune does nothing while the limit is not reached', () => {
  const f = tmpDb();
  const c = new EmbeddingCache(f, 'e5', 4);
  c.put('a', vec(1));
  expect(c.prune(100)).toBe(0);
  expect(c.get('a')).not.toBeNull();
  c.close(); unlinkSync(f);
});

test('🟢 withCache: the model is called ONLY for misses', async () => {
  const f = tmpDb();
  const c = new EmbeddingCache(f, 'e5', 4);
  const seen: string[][] = [];
  const base = {
    dim: 4,
    async embed(texts: string[]) {
      seen.push([...texts]);
      return texts.map((_, i) => vec(i));
    },
  };
  const wrapped = withCache(base, c);

  await wrapped.embed(['a', 'b']);
  expect(seen[0]).toEqual(['a', 'b']);

  // second pass: both are known — the model must not be called at all
  await wrapped.embed(['a', 'b']);
  expect(seen.length).toBe(1);

  // mixed: the model gets ONLY what is new, the batch stays dense
  await wrapped.embed(['a', 'c', 'b', 'd']);
  expect(seen[1]).toEqual(['c', 'd']);

  c.close(); unlinkSync(f);
});

test('🟢 withCache preserves the ORDER on mixed hits', async () => {
  const f = tmpDb();
  const c = new EmbeddingCache(f, 'e5', 4);
  const base = {
    dim: 4,
    // by the first character, so the result is identifiable
    async embed(texts: string[]) {
      return texts.map((t) => Float32Array.from([t.charCodeAt(0), 0, 0, 0]));
    },
  };
  const w = withCache(base, c);
  await w.embed(['b']);                       // put 'b' into the cache
  const out = await w.embed(['a', 'b', 'c']); // 'b' from the cache, the rest are new
  expect(out.map((v) => v[0])).toEqual([97, 98, 99]);
  c.close(); unlinkSync(f);
});

test('withCache does not crash on empty input', async () => {
  const f = tmpDb();
  const c = new EmbeddingCache(f, 'e5', 4);
  const w = withCache({ dim: 4, embed: async () => [] }, c);
  expect(await w.embed([])).toEqual([]);
  c.close(); unlinkSync(f);
});
