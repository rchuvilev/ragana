// Weighting a SUB-QUERY's lists down in the fusion.
//
// 🔴 NOT THE WEIGHTS THAT WERE REJECTED. `rrf` used to take weights for
// tilting the ARMS — "make meaning dominant" — and that was measured
// worse on 25 513 chunks: a vector weight of 1.5 traded three ticket
// documents for a ci-check.py and a PNG. This is a different knob: the
// two arms still count the same, but lists produced by a DERIVED query
// (a cross-language bridge) count for less than the user's own words.
//
// Why it is needed, measured end to end: adding a bridged sub-query at
// full weight moved R@1 78.9% -> 73.7% and MRR 0.816 -> 0.763, because
// the bridge terms lift the competitors as much as the target, and four
// lists instead of two inflate every score (0.0301 -> 0.0629), which
// also breaks the calibration of MIN_TOP_SCORE.

import { describe, expect, test } from 'bun:test';
import { rrf } from '../src/core/fusion.mjs';

const hit = (id: string) => ({ id, index: 0, score: 1 });

describe('rrf weights', () => {
  test('no weights given: every list counts the same, as before', () => {
    const out = rrf([[hit('a'), hit('b')], [hit('b'), hit('a')]]);
    expect(out[0].score).toBeCloseTo(1 / 61 + 1 / 62, 6);
    expect(out.map((o) => o.id).sort()).toEqual(['a', 'b']);
  });

  test('🔴 a weighted list contributes proportionally less', () => {
    const full = rrf([[hit('x')]]);
    const half = rrf([[hit('x')]], { weights: [0.5] });
    expect(half[0].score).toBeCloseTo(full[0].score * 0.5, 9);
  });

  test('🔴 a weak list cannot outvote the primary one', () => {
    // The primary query ranks `right` first; a derived query ranks
    // `wrong` first. At equal weight they tie on rank alone, and the
    // order comes down to insertion. Weighted down, the primary wins.
    const primary = [hit('right'), hit('wrong')];
    const derived = [hit('wrong'), hit('right')];

    const even = rrf([primary, derived]);
    expect(even[0].score).toBeCloseTo(even[1].score, 9);

    const tilted = rrf([primary, derived], { weights: [1, 0.3] });
    expect(tilted[0].id).toBe('right');
    expect(tilted[0].score).toBeGreaterThan(tilted[1].score);
  });

  test('🔴 a derived list still PROMOTES what it alone found', () => {
    // The point of keeping the bridge at all: a chunk no other list has
    // must still be able to enter the result, just lower.
    const out = rrf([[hit('a')], [hit('only-bridge')]], { weights: [1, 0.3] });
    expect(out.map((o) => o.id)).toContain('only-bridge');
    expect(out[0].id).toBe('a');
  });

  test('weights shorter than the lists fall back to 1', () => {
    const out = rrf([[hit('a')], [hit('b')]], { weights: [0.5] });
    expect(out[0].id).toBe('b');
  });
});
