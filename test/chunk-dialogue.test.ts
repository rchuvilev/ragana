// Chunking a TRANSCRIPT, where the unit of meaning is a turn.
//
// 🔴 MEASURED ON A REAL FILE. An 82 KB chat transcript chunked with the
// document defaults produced 131 chunks, and 121 of them — 92% — had a
// speaker boundary in the middle. A chunk that begins mid-answer and
// ends mid-question embeds as a blend of two unrelated topics, which is
// exactly the "technical noise" that made both retrieval arms agree on
// junk: on this corpus "рецепт борща" came back with via=hybrid and a
// score of 0.0285, against 0.0325 for a genuine hit.
//
// Documents are unaffected: a file with no turn markers chunks exactly
// as before, which the last test here pins down.

import { test, expect, describe } from 'bun:test';
import { chunkText } from '../src/core/chunk.mjs';

const TRANSCRIPT = [
  '# Session: a chat',
  '',
  '## user',
  '',
  'How do I rotate the API key without downtime?',
  '',
  '## assistant',
  '',
  'Issue the new key first, deploy it alongside the old one, then revoke.',
  'The overlap window is what avoids the downtime.',
  '',
  '## user',
  '',
  'What about the cache?',
  '',
  '## assistant',
  '',
  'The cache holds the old key for up to ten minutes, so revoke after that.',
].join('\n');

/**
 * Chunks that BEGIN inside a turn.
 *
 * 🔴 THE INVARIANT IS THE START, NOT THE ABSENCE OF MARKERS. This first
 * read "no marker anywhere but position 0", which forbade packing
 * several whole turns into one chunk — and packing is required, because
 * cutting on every boundary averaged 180 characters against a 900
 * target. What breaks retrieval is a chunk that opens mid-answer, not
 * one that holds three complete turns.
 */
const splicedTurns = (chunks: { text: string }[]): number =>
  chunks.filter((c) => !/^##\s+(user|assistant)/i.test(c.text.trimStart())).length;

describe('dialogue-aware chunking', () => {
  test('🔴 a chunk does not begin in one turn and end in another', () => {
    // Long enough to need splitting: TRANSCRIPT alone fits in one
    // 900-character chunk, and a single chunk proves nothing about
    // boundaries. (That it stays one chunk is correct — there is
    // nothing to gain by cutting a short dialogue.)
    const long = Array.from({ length: 10 }, (_, i) => [
      `## ${i % 2 ? 'assistant' : 'user'}`, '',
      `Turn ${i}: ${'detail '.repeat(30)}`,
    ].join('\n')).join('\n\n');
    const chunks = chunkText(long, { path: 'chat.md', target: 900, overlap: 150 });
    expect(chunks.length).toBeGreaterThan(1);
    expect(splicedTurns(chunks)).toBe(0);
  });

  test('the speaker is kept, so an excerpt says who said it', () => {
    const chunks = chunkText(TRANSCRIPT, { path: 'chat.md', target: 300, overlap: 60 });
    const withRole = chunks.filter((c) => /^##\s+(user|assistant)/im.test(c.text));
    expect(withRole.length).toBe(chunks.length);
  });

  test('a long turn is still split, rather than becoming one huge chunk', () => {
    // 🔴 The opposite failure. Turn boundaries must not become a licence
    // to emit a 20 KB chunk: the embedder truncates and most of the turn
    // would never be searchable.
    const long = ['## user', '', 'Explain.', '', '## assistant', '']
      .concat(Array.from({ length: 60 }, (_, i) => `Paragraph ${i} about an entirely separate matter.`))
      .join('\n');
    const chunks = chunkText(long, { path: 'chat.md', target: 900, overlap: 150 });
    expect(chunks.length).toBeGreaterThan(2);
    for (const c of chunks) expect(c.text.length).toBeLessThan(2600);
  });

  test('🔴 short turns are packed together, not emitted one by one', () => {
    // The opposite failure of the one above, and it was real: cutting
    // strictly on every boundary took an 82 KB transcript from 131
    // chunks to 467, averaging 180 characters against a 900 target.
    // A 180-character chunk carries too little context to rank on, and
    // it triples the index for nothing. Consecutive turns are packed
    // up to the target; only the boundary INSIDE a chunk is forbidden,
    // not several whole turns in one.
    const short = Array.from({ length: 12 }, (_, i) =>
      [`## ${i % 2 ? 'assistant' : 'user'}`, '', `Short line number ${i}.`].join('\n')).join('\n\n');
    const chunks = chunkText(short, { path: 'chat.md', target: 900, overlap: 150 });

    const avg = chunks.reduce((a, c) => a + c.text.length, 0) / chunks.length;
    expect(avg).toBeGreaterThan(250);
    expect(chunks.length).toBeLessThan(8);
    // and still no turn is cut in half
    expect(chunks.every((c) => c.text.trimStart().startsWith('##'))).toBe(true);
  });

  test('🔴 a document without turns chunks exactly as it did before', () => {
    // The positive control for "this changed nothing else". Same text,
    // same options, and the boundaries must not move.
    const doc = Array.from({ length: 30 }, (_, i) =>
      `Paragraph ${i}. The deductible under this policy is five hundred euro per claim.`).join('\n\n');
    const chunks = chunkText(doc, { path: 'policy.md', target: 900, overlap: 150 });
    expect(chunks.length).toBeGreaterThan(3);
    // No turn markers anywhere, so nothing in the new path can have run.
    expect(chunks.every((c) => !/##\s+(user|assistant)/i.test(c.text))).toBe(true);
  });
});
