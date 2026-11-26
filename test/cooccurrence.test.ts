import { test, expect } from 'bun:test';
import { Cooccurrence } from '../src/cooccurrence.ts';
import { unlinkSync } from 'node:fs';

const tmpDb = () => `/tmp/ragana-cooc-${Math.random().toString(36).slice(2)}.sqlite`;

/** A corpus in which the links are set deliberately. */
function fill(c: Cooccurrence): void {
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
  c.flush();
}

test('the vocabulary fills up and counts the terms', () => {
  const f = tmpDb();
  const c = new Cooccurrence(f);
  fill(c);
  const s = c.stats();
  expect(s.terms).toBeGreaterThan(5);
  expect(s.pairs).toBeGreaterThan(10);
  c.close(); unlinkSync(f);
});

test('🟢 it finds related terms from the corpus', () => {
  const f = tmpDb();
  const c = new Cooccurrence(f);
  fill(c);
  // limit=10: "ставка" and "погашение" occur with "ипотека" in every
  // chunk, but other words from the same sentences stand next to it
  // too, so they may not make the top five. We check the PRESENCE of
  // the link, not its position — the position depends on the corpus.
  const rel = c.related('ипотека', 10).map((r) => r.term);
  expect(rel.some((t) => t.startsWith('ставк'))).toBe(true);
  expect(rel.some((t) => t.startsWith('погаш'))).toBe(true);
  c.close(); unlinkSync(f);
});

test('🔴 it does NOT link terms from different contexts', () => {
  // Without this control a vocabulary that returns everything would
  // look like it works: "ипотека -> гарантия" would be a false link.
  const f = tmpDb();
  const c = new Cooccurrence(f);
  fill(c);
  const rel = c.related('ипотека', 10).map((r) => r.term);
  expect(rel.some((t) => t.startsWith('гарант'))).toBe(false);
  expect(rel.some((t) => t.startsWith('оборудован'))).toBe(false);
  c.close(); unlinkSync(f);
});

test('a rare term yields no links (too little statistics)', () => {
  const f = tmpDb();
  const c = new Cooccurrence(f);
  c.add('Уникальное словосочетание встречается однажды');
  c.flush();
  // Once or twice — the links would be accidental
  expect(c.related('уникальное')).toEqual([]);
  c.close(); unlinkSync(f);
});

test('an unknown term gives an empty result', () => {
  const f = tmpDb();
  const c = new Cooccurrence(f);
  fill(c);
  expect(c.related('квазимодо')).toEqual([]);
  expect(c.expand('квазимодо кракозябра')).toEqual([]);
  c.close(); unlinkSync(f);
});

test('expand does not duplicate words already present', () => {
  const f = tmpDb();
  const c = new Cooccurrence(f);
  fill(c);
  const added = c.expand('ипотека ставка');
  expect(added.some((t) => t.startsWith('ставк'))).toBe(false);
  c.close(); unlinkSync(f);
});

test('expand respects the limit', () => {
  const f = tmpDb();
  const c = new Cooccurrence(f);
  fill(c);
  expect(c.expand('ипотека ставка погашение', 2, 3).length).toBeLessThanOrEqual(3);
  c.close(); unlinkSync(f);
});

test('short words and stop words are ignored', () => {
  const f = tmpDb();
  const c = new Cooccurrence(f);
  for (let i = 0; i < 5; i++) c.add('и в на с по не а о от за для при');
  c.flush();
  // Из одних стоп-слов пар быть не должно
  expect(c.stats().pairs).toBe(0);
  c.close(); unlinkSync(f);
});

test('clear wipes what has accumulated', () => {
  const f = tmpDb();
  const c = new Cooccurrence(f);
  fill(c);
  expect(c.stats().terms).toBeGreaterThan(0);
  c.clear();
  expect(c.stats()).toEqual({ terms: 0, pairs: 0 });
  c.close(); unlinkSync(f);
});

test('the data survives a close', () => {
  const f = tmpDb();
  const a = new Cooccurrence(f);
  fill(a);
  const before = a.stats();
  a.close();

  const b = new Cooccurrence(f);
  expect(b.stats()).toEqual(before);
  expect(b.related('ипотека').length).toBeGreaterThan(0);
  b.close(); unlinkSync(f);
});

test('empty and one-word texts do not break it', () => {
  const f = tmpDb();
  const c = new Cooccurrence(f);
  c.add('');
  c.add('одно');
  c.flush();
  expect(c.stats().pairs).toBe(0);
  c.close(); unlinkSync(f);
});
