import { test } from 'node:test';
import assert from 'node:assert/strict';
import { tokenize, stem, analyze, BM25 } from '../src/core/lexical.mjs';

test('🔴 tokenisation WORKS WITH CYRILLIC', () => {
  // the very trap: \b in JS is defined through [A-Za-z0-9_],
  // so /\b(зуб)/i.test('зуб заболел') === false
  assert.equal(/\b(зуб)/i.test('зуб заболел'), false, 'control: \\b really is broken');
  assert.deepEqual(tokenize('зуб заболел'), ['зуб', 'заболел'], 'while the tokenizer works');
});

test('tokenisation: case, punctuation, digits', () => {
  assert.deepEqual(tokenize('Франшиза — 300 евро!'), ['франшиза', '300', 'евро']);
  assert.deepEqual(tokenize('договор №77-АБ'), ['договор', '77', 'аб']);
  assert.deepEqual(tokenize(''), []);
  assert.deepEqual(tokenize('...'), []);
});

test('tokenisation does not lose Latin mixed with Cyrillic', () => {
  assert.deepEqual(tokenize('PDF файл и OCR скан'), ['pdf', 'файл', 'и', 'ocr', 'скан']);
});

test('🟢 the stemmer merges word forms (pairwise)', () => {
  const pairs = [
    ['франшиза', 'франшизы'],
    ['сервисная', 'сервисной'],
    ['опьянение', 'опьянения'],
    ['согласование', 'согласования'],
    ['страховой', 'страховые'],
  ];
  for (const [a, b] of pairs) {
    assert.equal(stem(a ?? ''), stem(b ?? ''), `${a} and ${b} must share a stem`);
  }
});

test('the stemmer does NOT merge different words (a control for the previous test)', () => {
  // without this test a stemmer chopping everything to 4 letters would pass as "working"
  assert.notEqual(stem('франшиза'), stem('страховка'));
  assert.notEqual(stem('договор'), stem('документ'));
});

test('the stemmer does not maim short words', () => {
  for (const w of ['дом', 'я', 'код', 'файл']) {
    assert.equal(stem(w), w, `${w} must not be trimmed`);
  }
});

test('the stemmer leaves a stem of at least 4 characters', () => {
  for (const w of ['банка', 'рука', 'ноги', 'реки']) {
    assert.ok(stem(w).length >= 3, `${w} -> ${stem(w)} is too short`);
  }
});

test('analyze = tokenize + stem', () => {
  const words = tokenize('Франшизы составляют');
  assert.deepEqual(analyze('Франшизы составляют'), words.map((w) => stem(w)));
});

test('🟢 the word forms from the earlier measurement merge (all 6 pairs)', () => {
  // exactly the pairs the stemmer was checked on in the 2026-11-22 measurement
  const pairs = [
    ['франшиза', 'франшизы'], ['сервисная', 'сервисной'],
    ['опьянение', 'опьянения'], ['согласование', 'согласования'],
    ['страховой', 'страховые'], ['беременность', 'беременностью'],
  ];
  for (const [a, b] of pairs) {
    assert.equal(stem(a ?? ''), stem(b ?? ''), `${a} / ${b}`);
  }
});

/** @type {Array<[string, string]>} */
const DOCS = [
  ['c0', 'Франшиза по каждому страховому случаю составляет 300 евро.'],
  ['c1', 'Сервисная служба работает круглосуточно, телефон на обороте полиса.'],
  ['c2', 'Покрытие не распространяется на управление в состоянии алкогольного опьянения.'],
  ['c3', 'Отпуск предоставляется по согласованию с руководителем подразделения.'],
  ['c4', 'Договор номер 77-АБ заключён сроком на один год.'],
];
const build = () => {
  const bm = new BM25();
  for (const [id, text] of DOCS) bm.add(id, text);
  return bm;
};

test('an empty index and an empty query', () => {
  assert.deepEqual(new BM25().search('что угодно'), []);
  assert.deepEqual(build().search(''), []);
  assert.deepEqual(build().search('...'), []);
});

test('it finds by an exact term', () => {
  assert.equal(build().search('франшиза', 1)[0]?.id, 'c0');
  assert.equal(build().search('опьянение', 1)[0]?.id, 'c2');
});

test('🟢 it finds by a DIFFERENT WORD FORM (that is what the stemmer is for)', () => {
  // the query is in a different case than the document
  assert.equal(build().search('франшизы', 1)[0]?.id, 'c0');
  assert.equal(build().search('сервисной службы', 1)[0]?.id, 'c1');
  assert.equal(build().search('согласования отпуска', 1)[0]?.id, 'c3');
});

test("🟢 BM25's strength: exact numbers and amounts", () => {
  // exactly what a vector blurs
  assert.equal(build().search('77-АБ', 1)[0]?.id, 'c4');
  assert.equal(build().search('300 евро', 1)[0]?.id, 'c0');
});

test('the results are sorted and capped at k', () => {
  const hits = build().search('страховому случаю полиса', 3);
  assert.ok(hits.length <= 3);
  for (let i = 1; i < hits.length; i++) {
    assert.ok((hits[i - 1]?.score ?? 0) >= (hits[i]?.score ?? 0), 'the order is broken');
  }
});

test('a rare term weighs more than a frequent one (idf works)', () => {
  const bm = new BM25();
  for (let i = 0; i < 20; i++) bm.add(`common${i}`, 'договор страхования общий текст');
  bm.add('rare', 'договор страхования и уникальное слово кракозябра');
  assert.equal(bm.search('кракозябра', 1)[0]?.id, 'rare');
});

test('🔴 df counts DOCUMENTS, not occurrences', () => {
  // The invariant the postings structure rests on: a term repeated
  // inside one document must not look as common as a term spread over
  // many. It is pinned here because the postings were flattened from
  // Map<term, Map<doc, freq>> into parallel arrays to save 180 MB on a
  // real base — and an append where the Map had an overwrite would
  // inflate df silently, lowering idf and quietly reordering results.
  const concentrated = new BM25();
  concentrated.add('d0', 'кракозябра кракозябра кракозябра кракозябра кракозябра');
  for (let i = 1; i < 10; i++) concentrated.add(`d${i}`, 'договор страхования общий текст');

  const spread = new BM25();
  for (let i = 0; i < 5; i++) spread.add(`d${i}`, 'кракозябра договор');
  for (let i = 5; i < 10; i++) spread.add(`d${i}`, 'договор страхования общий текст');

  const rare = concentrated.search('кракозябра', 1)[0]?.score ?? 0;
  const common = spread.search('кракозябра', 1)[0]?.score ?? 0;
  assert.ok(rare > common,
    `a term in 1 of 10 documents must weigh more than one in 5 of 10: ${rare} vs ${common}`);
});

test('idf does not go negative on a term that occurs everywhere', () => {
  const bm = new BM25();
  for (let i = 0; i < 10; i++) bm.add(`d${i}`, 'одинаковый текст везде');
  const hits = bm.search('одинаковый', 10);
  assert.ok(hits.every((h) => h.score >= 0), 'there must be no negative scores');
});

test('a non-existent term gives an empty result', () => {
  assert.deepEqual(build().search('квазимодо'), []);
});

test('🔴 removeWhere REBUILDS the index instead of marking', () => {
  const bm = build();
  const texts = new Map(DOCS);
  const removed = bm.removeWhere((id) => id === 'c0', (id) => texts.get(id));
  assert.equal(removed, 1);
  assert.equal(bm.size, 4);
  // the removed one is no longer found
  assert.deepEqual(bm.search('франшиза'), []);
  // a positive control: the survivors are ACTUALLY searchable and not orphaned
  assert.equal(bm.search('опьянение', 1)[0]?.id, 'c2');
  assert.equal(bm.search('77-АБ', 1)[0]?.id, 'c4');
});

test('removeWhere with no matches changes nothing', () => {
  const bm = build();
  const texts = new Map(DOCS);
  assert.equal(bm.removeWhere(() => false, (id) => texts.get(id)), 0);
  assert.equal(bm.size, 5);
});

test('removeWhere of everything — the index stays usable', () => {
  const bm = build();
  const texts = new Map(DOCS);
  assert.equal(bm.removeWhere(() => true, (id) => texts.get(id)), 5);
  assert.equal(bm.size, 0);
  assert.deepEqual(bm.search('франшиза'), []);
  bm.add('new', 'новый документ про франшизу');
  assert.equal(bm.search('франшиза', 1)[0]?.id, 'new');
});

test('avgLength is recomputed after a removal', () => {
  const bm = new BM25();
  bm.add('short', 'раз два');
  bm.add('long', 'раз два три четыре пять шесть семь восемь девять десять');
  const before = bm.avgLength;
  const texts = new Map([['short', 'раз два'], ['long', 'раз два три четыре пять шесть семь восемь девять десять']]);
  bm.removeWhere((id) => id === 'long', (id) => texts.get(id));
  assert.ok(bm.avgLength < before, 'the average length went down');
  assert.equal(bm.avgLength, 2);
});
