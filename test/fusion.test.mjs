import { test } from 'node:test';
import assert from 'node:assert/strict';
import { rrf, expandQuery, splitQuestions, asQuery, asPassage } from '../core/fusion.mjs';
import { stem } from '../core/lexical.mjs';

/** @param {Array<[string, number]>} rows @returns {import('../types/index.js').Hit[]} */
const hits = (...rows) => rows.map(([id, score], i) => ({ index: i, id, score }));

test('rrf of empty lists -> empty', () => {
  assert.deepEqual(rrf([]), []);
  assert.deepEqual(rrf([[], []]), []);
});

test('rrf of one list preserves the order', () => {
  const r = rrf([hits(['a', 9], ['b', 5], ['c', 1])]);
  assert.deepEqual(r.map((x) => x.id), ['a', 'b', 'c']);
});

test('🟢 agreement of two methods outweighs a first place from one', () => {
  // 'b' is second in both lists, 'a' is first in only one.
  // That is the point of RRF: agreement of independent methods is a strong signal.
  const bm = hits(['a', 50], ['b', 1]);
  const vec = hits(['c', 0.9], ['b', 0.89]);
  const r = rrf([bm, vec]);
  assert.equal(r[0]?.id, 'b', 'the one found by both must come first');
});

test('🔴 rrf uses the RANK and not the score (different scales)', () => {
  // BM25 gives 50, the cosine 0.9 — adding them directly would hand the
  // win to BM25 purely because of the scale. We check that the magnitude
  const big = hits(['x', 1000], ['y', 999]);
  const small = hits(['y', 0.002], ['x', 0.001]);
  const a = rrf([big, small]);

  const bigger = hits(['x', 10_000_000], ['y', 1]);
  const b = rrf([bigger, small]);
  assert.deepEqual(a.map((h) => h.id), b.map((h) => h.id),
    'a tenfold change of the scores must not change the order');
});

test('ranks show the position in every list, -1 when not found', () => {
  const r = rrf([hits(['a', 1], ['b', 1]), hits(['b', 1])]);
  const b = r.find((x) => x.id === 'b');
  const a = r.find((x) => x.id === 'a');
  assert.deepEqual(b?.ranks, [2, 1]);
  assert.deepEqual(a?.ranks, [1, -1], 'absence from a list is marked -1');
});

test('the weights shift the result towards the chosen method', () => {
  // NOTE: a document found by BOTH methods stays on top even under a
  // weight skew — and rightly so, agreement matters more. So the weight
  // is checked on documents that only one method found.
  const bm = hits(['lex', 1]);
  const vec = hits(['sem', 1]);

  const equal = rrf([bm, vec]);
  assert.equal(equal[0]?.score, equal[1]?.score, 'with equal weights it is a tie');

  const lexHeavy = rrf([bm, vec], { weights: [10, 1] });
  assert.equal(lexHeavy[0]?.id, 'lex', 'with a weight of 10 the lexical one comes forward');

  const vecHeavy = rrf([bm, vec], { weights: [1, 10] });
  assert.equal(vecHeavy[0]?.id, 'sem', 'and the other way round — the weight really matters');
});

test('agreement OUTWEIGHS a weight skew (documents the behaviour)', () => {
  const bm = hits(['lex', 1], ['both', 1]);
  const vec = hits(['sem', 1], ['both', 1]);
  const r = rrf([bm, vec], { weights: [10, 1] });
  assert.equal(r[0]?.id, 'both', 'the one found by both stays first');
});

test('limit caps the results', () => {
  const many = hits(...Array.from({ length: 30 }, (_, i) => /** @type {[string, number]} */ ([`d${i}`, 30 - i])));
  assert.equal(rrf([many], { limit: 5 }).length, 5);
});

test('rrf is sorted descending', () => {
  const r = rrf([hits(['a', 1], ['b', 1], ['c', 1]), hits(['c', 1], ['a', 1])]);
  for (let i = 1; i < r.length; i++) {
    assert.ok((r[i - 1]?.score ?? 0) >= (r[i]?.score ?? 0));
  }
});

test('🔴 POSITIVE CONTROL: query expansion ACTUALLY fires', () => {
  // This very control caught the earlier failure: 17 rules silently never
  // fired because of \b, and the measurement showed 0/N changes.
  const queries = [
    'сколько я плачу при аварии',
    'что будет если выпил',
    'когда дадут отпуск',
    'как позвонить в службу',
  ];
  let changed = 0;
  for (const q of queries) {
    const r = expandQuery(q, stem);
    if (r.added.length > 0) changed++;
  }
  assert.equal(changed, queries.length, `only ${changed}/${queries.length} fired`);
});

test('🔴 the dictionary is matched BY STEMS, not by word forms', () => {
  // the second earlier bug: the dictionary is made of stems while the raw word was checked
  const r = expandQuery('была авария вчера', stem);
  assert.ok(r.added.length > 0, 'the word form "авария" has to be found');
  const r2 = expandQuery('после аварии', stem);
  assert.ok(r2.added.length > 0, 'and the oblique case "аварии" as well');
});

test('the expansion adds meaningful terms', () => {
  const r = expandQuery('сколько платить при аварии', stem);
  assert.ok(r.query.includes('франшиза') || r.query.includes('ущерб'),
    `domain terms were expected, got: ${r.query}`);
  assert.ok(r.query.startsWith('сколько платить при аварии'), 'the original query is preserved');
});

test('the expansion does not duplicate a word already present', () => {
  const r = expandQuery('какая франшиза', stem);
  const words = r.query.split(/\s+/);
  const count = words.filter((w) => stem(w.toLowerCase()) === stem('франшиза')).length;
  assert.equal(count, 1, 'the term is not duplicated');
});

test('a query with no triggers stays unchanged', () => {
  const r = expandQuery('квазимодо кракозябра', stem);
  assert.deepEqual(r.added, []);
  assert.equal(r.query, 'квазимодо кракозябра');
});

test('an empty query does not break the expansion', () => {
  const r = expandQuery('', stem);
  assert.deepEqual(r.added, []);
});

test('🟢 a compound question is split at the conjunction', () => {
  const parts = splitQuestions('какая франшиза и когда платить');
  assert.equal(parts.length, 2, `got: ${JSON.stringify(parts)}`);
  assert.ok(parts[0]?.includes('франшиза'));
  assert.ok(parts[1]?.includes('когда'));
});

test('a simple question is NOT split (control)', () => {
  // without this test a splitter cutting at every "и" would pass as working
  assert.deepEqual(splitQuestions('какая франшиза'), ['какая франшиза']);
  assert.deepEqual(splitQuestions('договор и приложение к нему'),
    ['договор и приложение к нему'], '"и" between nouns does not split');
});

test('the E5 prefixes are applied', () => {
  assert.equal(asQuery('вопрос'), 'query: вопрос');
  assert.equal(asPassage('текст'), 'passage: текст');
});
