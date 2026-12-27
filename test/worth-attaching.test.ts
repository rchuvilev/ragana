// When is a search worth attaching to a prompt nobody asked to search?
//
// 🔴 EVERY NUMBER HERE WAS MEASURED ON A FROZEN, CLEANED SNAPSHOT of the
// 3393-chunk agent corpus — never the live index, which auto-indexes the
// notes written about these very measurements and so grades itself.

import { describe, expect, test } from 'bun:test';
import { worthAttaching, MIN_TOP_SCORE } from '../src/cli/context.ts';

const BIG = 3393;

describe('worthAttaching', () => {
  test('nothing agreed means nothing to attach', () => {
    expect(worthAttaching(0, BIG, 0.0328)).toBe(false);
  });

  test('🔴 one agreeing document is not agreement', () => {
    // Measured: every junk query that got past the via-filter had exactly
    // one agreed citation; all 20 real questions had two or more.
    expect(worthAttaching(1, BIG, 0.0328)).toBe(false);
    expect(worthAttaching(2, BIG, 0.0328)).toBe(true);
  });

  test('🔴 a small base is not asked for a second opinion it cannot give', () => {
    // On a 3-chunk base every real question gets exactly one agreed
    // citation — there is no second document to agree with it.
    expect(worthAttaching(1, 3, 0.0328)).toBe(true);
    expect(worthAttaching(0, 3, 0.0328)).toBe(false);
    expect(worthAttaching(1, 199, 0.0164)).toBe(true);
    expect(worthAttaching(1, 200, 0.0328)).toBe(false);
  });

  test('🔴 two weak agreements are not an answer either', () => {
    // The gap this closes: "сколько зубов у взрослой лошади" passed with
    // 2 agreed citations at top score 0.0289, while NEITHER "лошадь" nor
    // "зубы" exists in the corpus. On the clean snapshot:
    //
    //   real questions  top 0.0320 .. 0.0328
    //   junk            top 0.0289 .. 0.0292
    //
    // The cut is not a corpus constant. RRF with k=60 has a fixed scale:
    // 0.0328 is exactly 2/61, rank 1 in BOTH arms. So the threshold is a
    // statement about RANK — a real answer lands in the first few of both
    // arms, the surviving junk reaches rank ~10.
    expect(worthAttaching(2, BIG, 0.0289)).toBe(false);
    expect(worthAttaching(2, BIG, 0.0320)).toBe(true);
  });

  test('🔴 the threshold is a rank, expressed in RRF units', () => {
    const K = 60;
    const rrf = (...ranks: number[]) =>
      ranks.reduce((s, r) => s + 1 / (K + r), 0);
    // Rank 3 in both arms must pass; rank 10 in both must not.
    expect(MIN_TOP_SCORE).toBeLessThanOrEqual(rrf(3, 3));
    expect(MIN_TOP_SCORE).toBeGreaterThan(rrf(10, 10));
  });

  test('a small base is exempt from the score floor too', () => {
    // Few chunks means few ranks: insisting on a rank-3 score there
    // would silence the base that has only three documents.
    expect(worthAttaching(1, 3, 0.0164)).toBe(true);
  });
});
