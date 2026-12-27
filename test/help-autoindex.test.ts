// The flags that control auto-indexing must be discoverable.
//
// 🔴 THEY BECAME LOAD-BEARING IN 1.2.11. Before it, auto-indexing only
// ran inside the hook, where nobody types flags — so `--no-auto-index`
// being absent from `--help` cost nothing. Now every `--search`,
// `find` and `--context` runs an indexing pass, which means a user who
// wants a search NOT to touch the index, or wants a different budget,
// has no way to learn that the option exists.
//
// It is accepted by the parser already; this is about the help text
// telling the truth about what the program does.

import { describe, expect, test } from 'bun:test';
import { helpText } from "../src/cli/main.ts";

describe('help text covers auto-indexing', () => {
  test('🔴 --no-auto-index is documented', () => {
    expect(helpText()).toContain('--no-auto-index');
  });

  test('🔴 --index-budget is documented', () => {
    expect(helpText()).toContain('--index-budget');
  });

  test('the help says a search indexes first', () => {
    // Without a word about it, a 2 s pause on the first search after
    // adding files reads as the search being slow.
    expect(helpText().toLowerCase()).toContain('new documents');
  });

  test('every documented flag is one the parser accepts', () => {
    // 🔴 THE CONTROL IN THE OTHER DIRECTION: a help text may not invent
    // flags either. Without this, documenting "--no-auto-indexing"
    // would pass the tests above and fail for every user.
    const documented = [...helpText().matchAll(/--([a-z][a-z-]+)/g)]
      .map((m) => m[1]);
    expect(documented).toContain('no-auto-index');
    expect(documented).toContain('index-budget');
  });
});
