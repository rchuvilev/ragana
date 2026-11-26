import { test } from 'node:test';
import assert from 'node:assert/strict';
import { IDBFactory, IDBKeyRange as KR } from 'fake-indexeddb';
import { Cooc } from '../core/cooc.mjs';
import { memoryKv, indexedDbKv } from '../core/kv.mjs';

globalThis.IDBKeyRange = KR;

/** @param {Cooc} c */
async function fill(c) {
  // "ипотека" (mortgage) consistently neighbours "ставка" and "погашение"
  for (let i = 0; i < 5; i++) {
    c.add('Ипотека оформляется по ставке банка с досрочным погашением');
  }
  for (let i = 0; i < 4; i++) {
    c.add('Ставка по ипотеке фиксируется договором погашения');
  }
  // "гарантия" (warranty) lives in its own context
  for (let i = 0; i < 4; i++) {
    c.add('Гарантия распространяется на ремонт оборудования поставщиком');
  }
  await c.flush();
}

/**
 * A run over BOTH storage implementations: otherwise a divergence in
 * the contract would only surface in the browser, where debugging costs
 * the most.
 * @type {Array<[string, () => Promise<import('../core/kv.mjs').KvStore>]>}
 */
const stores = [
  ['memory', async () => memoryKv()],
  ['indexeddb', async () => indexedDbKv(new IDBFactory(), 'c' + Math.random())],
];

for (const [name, make] of stores) {
  test(`[${name}] the vocabulary fills up`, async () => {
    const c = new Cooc(await make());
    await fill(c);
    const s = await c.stats();
    assert.ok(s.terms > 5, `terms ${s.terms}`);
    assert.ok(s.pairs > 10, `pairs ${s.pairs}`);
  });

  test(`[${name}] 🟢 it finds related terms`, async () => {
    const c = new Cooc(await make());
    await fill(c);
    const rel = (await c.related('ипотека', 10)).map((r) => r.term);
    assert.ok(rel.some((t) => t.startsWith('ставк')), `ставка: ${rel}`);
    assert.ok(rel.some((t) => t.startsWith('погаш')), `погашение: ${rel}`);
  });

  test(`[${name}] 🔴 it does NOT link terms from different contexts`, async () => {
    // Without the control a vocabulary returning everything would look like it works
    const c = new Cooc(await make());
    await fill(c);
    const rel = (await c.related('ипотека', 20)).map((r) => r.term);
    assert.ok(!rel.some((t) => t.startsWith('гарант')), 'the warranty is not linked');
    assert.ok(!rel.some((t) => t.startsWith('оборудован')), 'the equipment is not linked');
  });

  test(`[${name}] a rare term yields no links`, async () => {
    const c = new Cooc(await make());
    c.add('Уникальное словосочетание встречается однажды');
    await c.flush();
    assert.deepEqual(await c.related('уникальное'), []);
  });

  test(`[${name}] an unknown term gives nothing`, async () => {
    const c = new Cooc(await make());
    await fill(c);
    assert.deepEqual(await c.related('квазимодо'), []);
    assert.deepEqual(await c.expand('квазимодо кракозябра'), []);
  });

  test(`[${name}] expand does not duplicate what is already there`, async () => {
    const c = new Cooc(await make());
    await fill(c);
    const added = await c.expand('ипотека ставка');
    assert.ok(!added.some((t) => t.startsWith('ставк')), 'ставка не продублирована');
  });

  test(`[${name}] expand respects the limit`, async () => {
    const c = new Cooc(await make());
    await fill(c);
    const added = await c.expand('ипотека ставка погашение', 2, 3);
    assert.ok(added.length <= 3, `got ${added.length}`);
  });

  test(`[${name}] stop words are ignored`, async () => {
    const c = new Cooc(await make());
    for (let i = 0; i < 5; i++) c.add('и в на с по не а о от за для при');
    await c.flush();
    assert.equal((await c.stats()).pairs, 0);
  });

  test(`[${name}] clear wipes it`, async () => {
    const c = new Cooc(await make());
    await fill(c);
    assert.ok((await c.stats()).terms > 0);
    await c.clear();
    assert.deepEqual(await c.stats(), { terms: 0, pairs: 0 });
  });

  test(`[${name}] accumulation adds up between flushes`, async () => {
    const c = new Cooc(await make());
    c.add('Ипотека со ставкой банка');
    await c.flush();
    const first = (await c.stats()).pairs;
    c.add('Ипотека со ставкой банка');
    await c.flush();
    // The pairs are the same, the values must grow while the key count must not
    assert.equal((await c.stats()).pairs, first, 'the keys did not multiply');
  });

  test(`[${name}] empty text does not break it`, async () => {
    const c = new Cooc(await make());
    c.add('');
    c.add('одно');
    await c.flush();
    assert.equal((await c.stats()).pairs, 0);
  });
}

test('🟢 the data survives recreating the object over the same storage', async () => {
  const kv = memoryKv();
  const a = new Cooc(kv);
  await fill(a);
  const before = await a.stats();

  const b = new Cooc(kv);
  assert.deepEqual(await b.stats(), before);
  assert.ok((await b.related('ипотека')).length > 0, 'связи читаются');
});
