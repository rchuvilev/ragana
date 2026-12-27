// What text BM25 is given for a chunk — and why the file name is in it.
//
// 🔴 MEASURED ON THE AGENT CORPUS (3377 chunks, 20 questions). Of the 7
// questions that miss rank 1, FIVE are ranking problems: the expected
// document is already in the candidate set at position 2-5. Only two
// are recall problems. So the gain here is in ordering what was already
// found, not in finding more.
//
// The file NAME turned out to carry signal the ranking threw away.
// Across every agreed citation:
//
//   expected documents : name/query overlap mean 0.113, max 0.800, >0 for 5
//   other documents    : name/query overlap mean 0.007, max 0.250, >0 for 1
//
// The case that exposed it: "как настраивали CNAME для домена Obscura"
// puts `sessions/Настройка CNAME для Obscura.md` SECOND, tied at exactly
// 0.0325 with a file that shares nothing with the query — and the tie
// is settled by sort order.
//
// ⚠️ LEXICAL ARM ONLY. The same decision was already measured for
// headings (see `Searcher`): the words helped in BM25 and HURT in the
// embedding, because E5 mean-pools and a prefix dilutes the vector.

import { describe, expect, test } from 'bun:test';
import { lexicalText } from '../src/cli/search.ts';

describe('lexicalText', () => {
  test('🔴 the file name is part of the lexical text', () => {
    const t = lexicalText({
      path: 'sessions/Настройка CNAME для Obscura.md',
      heading: null,
      text: 'упёрлось в права токена',
    });
    expect(t).toContain('Настройка CNAME');
    expect(t).toContain('упёрлось в права токена');
  });

  test('the heading still comes through, and before the body', () => {
    const t = lexicalText({ path: 'a/b.md', heading: 'Деплой', text: 'тело' });
    expect(t.indexOf('Деплой')).toBeLessThan(t.indexOf('тело'));
  });

  test('🔴 the extension is not a word to match on', () => {
    // "md" in every name would be a term the whole corpus shares, which
    // is noise. Separators become spaces so a hyphenated name is words.
    const t = lexicalText({ path: 'notes/deploy-guide.md', heading: null, text: 'x' });
    expect(t).toContain('deploy guide');
    expect(t).not.toContain('.md');
  });

  test('🔴 only the file name, not the folders above it', () => {
    // Every chunk of a project shares its folders; a term present in the
    // whole corpus carries no information and costs BM25 length
    // normalisation on every chunk.
    const t = lexicalText({
      path: 'sessions/2026/notes.md', heading: null, text: 'тело',
    });
    expect(t).toContain('notes');
    expect(t).not.toContain('sessions');
  });

  test('a chunk with neither heading nor useful name is just its text', () => {
    expect(lexicalText({ path: '', heading: null, text: 'тело' })).toBe('тело');
  });
});
