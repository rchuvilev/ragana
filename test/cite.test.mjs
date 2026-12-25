import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  link, dropped, mergeAdjacent, rehydrate,
  validateStructure, renderStructure, sourceLabel,
} from '../src/core/cite.mjs';

const SRC = 'Франшиза составляет 300 евро. Выплата производится в течение 10 дней. Сервис работает круглосуточно.';

/**
 * @param {string} id
 * @param {string} path
 * @param {number} start
 * @param {number} end
 * @param {number} [ord]
 * @param {number} [page]
 * @returns {import('../src/core/types.js').Chunk}
 */
const ch = (id, path, start, end, ord = 0, page = undefined) => {
  /** @type {any} */
  const c = { id, path, text: SRC.slice(start, end), start, end, ord };
  if (page !== undefined) c.page = page;
  return c;
};

const CHUNKS = [
  ch('p#0', 'polis.txt', 0, 28, 0, 1),
  ch('p#1', 'polis.txt', 29, 67, 1, 1),
  ch('p#2', 'polis.txt', 68, SRC.length, 2, 2),
  ch('o#0', 'other.txt', 0, 10, 0),
];
const byId = new Map(CHUNKS.map((c) => [c.id, c]));

test("link attaches the chunks' text", () => {
  const r = link([{ id: 'p#0', score: 0.9 }], byId);
  assert.equal(r.length, 1);
  assert.equal(r[0]?.chunk.text, SRC.slice(0, 28));
  assert.equal(r[0]?.score, 0.9);
});

test('link determines the source from ranks', () => {
  const r = link([
    { id: 'p#0', score: 1, ranks: [1, 2] },
    { id: 'p#1', score: 1, ranks: [1, -1] },
    { id: 'p#2', score: 1, ranks: [-1, 1] },
  ], byId, { limit: 9 });
  assert.equal(r[0]?.via, 'hybrid', 'found by both');
  assert.equal(r[1]?.via, 'lexical', 'BM25 only');
  assert.equal(r[2]?.via, 'vector', 'the vector only');
});

test('🔴 link learns which arm produced each list, not its position', () => {
  // The two lists per sub-query are what broke this: src/search.ts runs
  // one BM25 and one vector search FOR EVERY sub-query, and skips the
  // arm a --mode turned off. Reading ranks[0] as "lexical" then labelled
  // a pure vector search "words only", and in a split question an
  // excerpt both arms agreed on was called vector — which the agreement
  // rule drops from the agent block.
  const vectorOnly = link(
    [{ id: 'p#0', score: 1, ranks: [1] }], byId, { kinds: ['vector'] },
  );
  assert.equal(vectorOnly[0]?.via, 'vector', '--mode vector: BM25 never ran');

  const split = link(
    [{ id: 'p#0', score: 1, ranks: [-1, -1, 2, 3] }],
    byId,
    { kinds: ['lexical', 'vector', 'lexical', 'vector'] },
  );
  assert.equal(split[0]?.via, 'hybrid', 'both arms of the second sub-query');
});

test('link respects limit', () => {
  const many = CHUNKS.map((c) => ({ id: c.id, score: 1 }));
  assert.equal(link(many, byId, { limit: 2 }).length, 2);
});

test('🔴 a reference to a deleted chunk does not crash but IS VISIBLE through dropped()', () => {
  const ranked = [{ id: 'p#0', score: 1 }, { id: 'ghost#9', score: 1 }];
  const r = link(ranked, byId);
  assert.equal(r.length, 1, 'the ghost did not reach the results');
  assert.deepEqual(dropped(ranked, byId), ['ghost#9'], 'but it was recorded');
});

test('dropped is empty when everything is in place (control)', () => {
  assert.deepEqual(dropped([{ id: 'p#0' }], byId), []);
});

test('🟢 mergeAdjacent joins overlapping chunks of one file', () => {
  const cites = [
    { chunk: ch('a', 'f.txt', 0, 30), score: 0.9, via: /** @type {const} */ ('vector') },
    { chunk: ch('b', 'f.txt', 20, 50), score: 0.8, via: /** @type {const} */ ('vector') },
  ];
  const m = mergeAdjacent(cites);
  assert.equal(m.length, 1, 'they merged into one');
  assert.equal(m[0]?.chunk.start, 0);
  assert.equal(m[0]?.chunk.end, 50);
  assert.equal(m[0]?.score, 0.9, 'the best score is taken');
});

test('mergeAdjacent does NOT join different files', () => {
  const cites = [
    { chunk: ch('a', 'f1.txt', 0, 30), score: 0.9, via: /** @type {const} */ ('vector') },
    { chunk: ch('b', 'f2.txt', 10, 40), score: 0.8, via: /** @type {const} */ ('vector') },
  ];
  assert.equal(mergeAdjacent(cites).length, 2);
});

test('mergeAdjacent does NOT join distant chunks of one file (control)', () => {
  const cites = [
    { chunk: ch('a', 'f.txt', 0, 10), score: 0.9, via: /** @type {const} */ ('vector') },
    { chunk: ch('b', 'f.txt', 60, 80), score: 0.8, via: /** @type {const} */ ('vector') },
  ];
  assert.equal(mergeAdjacent(cites).length, 2, 'the gap is preserved');
});

test('rehydrate restores the verbatim text after a merge', () => {
  const cites = [
    { chunk: ch('a', 'polis.txt', 0, 28), score: 0.9, via: /** @type {const} */ ('vector') },
    { chunk: ch('b', 'polis.txt', 25, 60), score: 0.8, via: /** @type {const} */ ('vector') },
  ];
  const merged = mergeAdjacent(cites);
  assert.equal(merged[0]?.chunk.text, '', 'after the merge the text is cleared');
  const full = rehydrate(merged, () => SRC);
  assert.equal(full[0]?.chunk.text, SRC.slice(0, 60), 'a verbatim slice of the source');
});

test('rehydrate leaves untouched citations alone', () => {
  const cites = [{ chunk: ch('a', 'polis.txt', 0, 28), score: 1, via: /** @type {const} */ ('vector') }];
  assert.equal(rehydrate(cites, () => 'SOMETHING ELSE')[0]?.chunk.text, SRC.slice(0, 28));
});

// ---- the structure validator ----

const good = {
  sections: [
    { heading: 'Размер франшизы', refs: [{ chunkId: 'p#0' }] },
    { heading: 'Сроки', refs: [{ chunkId: 'p#1', start: 0, end: 10 }] },
  ],
};

test('🟢 a valid structure passes', () => {
  assert.deepEqual(validateStructure(good, byId), []);
});

test('🔴 A REFERENCE TO A NON-EXISTENT CHUNK — the main case', () => {
  // this is exactly what a model does when it hallucinates a source
  const bad = { sections: [{ heading: 'X', refs: [{ chunkId: 'invention#42' }] }] };
  const errs = validateStructure(bad, byId);
  assert.equal(errs.length, 1);
  assert.match(errs[0] ?? '', /does not exist/);
});

test("🔴 an interval outside the chunk's bounds", () => {
  const bad = { sections: [{ heading: 'X', refs: [{ chunkId: 'p#0', start: 0, end: 9999 }] }] };
  assert.match(validateStructure(bad, byId)[0] ?? '', /outside a chunk/);
});

test('a negative and an inverted interval', () => {
  assert.ok(validateStructure(
    { sections: [{ heading: 'X', refs: [{ chunkId: 'p#0', start: -5, end: 10 }] }] }, byId).length);
  assert.ok(validateStructure(
    { sections: [{ heading: 'X', refs: [{ chunkId: 'p#0', start: 20, end: 5 }] }] }, byId).length);
});

test('non-integer bounds are rejected', () => {
  const bad = { sections: [{ heading: 'X', refs: [{ chunkId: 'p#0', start: 1.5, end: 10 }] }] };
  assert.match(validateStructure(bad, byId)[0] ?? '', /non-integer/);
});

test('junk instead of a structure', () => {
  for (const junk of [null, 'a string', 42, [], {}, { sections: 'no' }, { sections: [] }]) {
    assert.ok(validateStructure(junk, byId).length > 0, `${JSON.stringify(junk)} has to be rejected`);
  }
});

test('an empty heading and empty refs are rejected', () => {
  assert.ok(validateStructure({ sections: [{ heading: '', refs: [{ chunkId: 'p#0' }] }] }, byId).length);
  assert.ok(validateStructure({ sections: [{ heading: 'X', refs: [] }] }, byId).length);
});

test('errors are collected over ALL sections, not just the first', () => {
  const bad = {
    sections: [
      { heading: 'X', refs: [{ chunkId: 'none#1' }] },
      { heading: 'Y', refs: [{ chunkId: 'none#2' }] },
    ],
  };
  assert.equal(validateStructure(bad, byId).length, 2);
});

test('🟢 renderStructure QUOTES verbatim and does not produce text', () => {
  const r = renderStructure(good, byId);
  assert.equal(r.length, 2);
  assert.equal(r[0]?.heading, 'Размер франшизы', 'a heading from the model is allowed');
  // while the text has to be a slice of the chunk
  assert.equal(r[0]?.quotes[0]?.text, byId.get('p#0')?.text);
  assert.ok(SRC.includes(r[0]?.quotes[0]?.text ?? '@@@'), 'the citation exists in the source');
  assert.equal(r[1]?.quotes[0]?.text, byId.get('p#1')?.text.slice(0, 10));
});

test('renderStructure fills in the page when there is one', () => {
  const r = renderStructure(good, byId);
  assert.equal(r[0]?.quotes[0]?.page, 1);
});

test('sourceLabel: the file name and the page', () => {
  assert.equal(sourceLabel(ch('x', 'a/b/polis.pdf', 0, 5, 0, 3)), 'polis.pdf, p. 3');
  assert.equal(sourceLabel(ch('x', 'notes.txt', 0, 5)), 'notes.txt');
});

test('🔴 merging never invents agreement', () => {
  // `hybrid` is what --context and the hook read as "both arms ranked
  // this passage". Two touching chunks found by one arm each are two
  // passages, not one agreement — measured leaking a junk prompt into
  // the hook before this.
  /** @type {(id: string, ord: number, start: number, end: number) => import('../src/core/types.js').Chunk} */
  const at = (id, ord, start, end) => ({ id, ord, path: 'a.md', start, end, text: 'x' });
  /** @type {import('../src/core/types.js').Citation} */
  const lex = { chunk: at('1', 0, 0, 10), score: 0.9, via: 'lexical' };
  /** @type {import('../src/core/types.js').Citation} */
  const vec = { chunk: at('2', 1, 10, 20), score: 0.5, via: 'vector' };
  assert.equal(mergeAdjacent([lex, vec])[0]?.via, 'lexical');
  // The better-scored part's label wins, whichever side it is on.
  assert.equal(mergeAdjacent([{ ...lex, score: 0.1 }, vec])[0]?.via, 'vector');
  // Real agreement survives.
  assert.equal(mergeAdjacent([{ ...lex, via: 'hybrid' }, vec])[0]?.via, 'hybrid');
});
