// One search mode, and the junk filter applied everywhere.
//
// 🔴 WHAT THIS CHANGES AND WHY. Measured on the `agent` project (81
// files of chat history): the junk prompt "рецепт борща с черносливом"
// returned a lead scoring 0.0164 through `--search`, and ZERO BYTES
// through `--hook`. That was not a broken threshold — `renderContext`
// filters on `via === 'hybrid'` (both retrieval methods agreed) and
// `--search` never called it. The two surfaces simply disagreed about
// what counts as an answer, and the looser one was the one a person
// reads.
//
// With a single mode the asymmetry has no reason left to exist: every
// search is hybrid, so agreement is always a meaningful signal, and
// the filter belongs on every surface.

import { test, expect, describe } from 'bun:test';
import { renderContext } from '../src/cli/context.ts';
import { parseArgs } from '../src/cli/main.ts';
import { MENU } from '../src/app/menu/menu.consts.ts';
import { FIELDS, DEFAULT_OPTIONS } from '../src/app/options/options.consts.ts';
import type { SearchOutcome } from '../src/cli/session.ts';
import type { WireCitation } from '../src/core/types.d.ts';

const cite = (via: string, score: number): WireCitation => ({
  path: 'doc.md', text: 'some text', score, via,
} as WireCitation);

const outcome = (citations: WireCitation[]): SearchOutcome => ({
  citations, result: { prompt: 'q', query: 'q', queries: ['q'] },
  log: null, project: 'default', tookMs: 1,
} as unknown as SearchOutcome);

describe('the junk filter', () => {
  test('🔴 a lead only one method found is not an answer', () => {
    // This is the 0.0164 "рецепт борща" case, in miniature.
    const block = renderContext(outcome([cite('lexical', 0.0164)]), 'борщ');
    expect(block).toBe('');
  });

  test('what both methods agreed on survives', () => {
    const block = renderContext(outcome([cite('hybrid', 0.03)]), 'real question');
    expect(block).toContain('doc.md');
  });

  test('🔴 requireAgreement:false still exists for callers that want raw leads', () => {
    // `find` is documented as returning weak leads on purpose — the
    // escape hatch stays, it is just no longer the default anywhere.
    const block = renderContext(outcome([cite('lexical', 0.0164)]), 'q', {
      requireAgreement: false,
    });
    expect(block).toContain('doc.md');
  });
});

describe('one mode', () => {
  test('🔴 --mode is gone from the parser', () => {
    // A flag that silently does nothing is worse than one that errors:
    // `--mode lexical` used to change results, and leaving it accepted
    // would promise behaviour that no longer exists.
    expect(parseArgs(['--search', 'q', '--mode', 'lexical']).unknown).toEqual(['--mode']);
  });

  test('the TUI offers no mode row', () => {
    expect(FIELDS.some((r) => r.key === 'mode')).toBe(false);
    expect('mode' in DEFAULT_OPTIONS.search).toBe(false);
  });

  test('no menu hint promises a choice of modes', () => {
    const text = JSON.stringify(MENU);
    expect(text).not.toContain('lexical');
    expect(text).not.toContain('vector');
  });
});
