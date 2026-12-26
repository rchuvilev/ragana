// Query expansion must not be tied to ONE domain.
//
// 🔴 MEASURED. `EXPANSIONS` shipped as 11 hand-written rules, every one
// of them about insurance or HR — franchise amounts, dental cover,
// drink-driving, maternity leave. They came from the first corpus this
// was tuned on and lifted MRR there from 0.77 to 0.94, which is why
// nobody noticed what they are: a dictionary that fires on exactly one
// subject and is dead weight everywhere else.
//
// On this project's own corpus (81 files of engineering chat history)
// not one rule ever fired: every search reported `added: []`, and the
// measured R@1 was 70%. A heuristic that silently does nothing on a
// user's actual documents is worse than none, because the flag
// (`--no-expand`) and the output field promise it is working.
//
// The fix is not more rules — a bigger hand-written dictionary is the
// same mistake at a larger size. It is to derive the expansion from
// the INDEX, so it adapts to whatever the documents are about.

import { test, expect, describe } from 'bun:test';
import { expandQuery } from '../src/core/fusion.mjs';

/** The project's own stemmer is overkill here; identity is enough. */
const id = (s: string): string => s;

describe('expansion is not hard-wired to one domain', () => {
  test('🔴 a technical question expands too, not only an insurance one', () => {
    // The control that fails on the shipped dictionary: this is a real
    // question from the measured set, and it produced `added: []`.
    const out = expandQuery('почему git ls-remote не мог прочитать имя пользователя', id, {
      vocabulary: ['токен', 'credential', 'helper', 'remote', 'аутентификация'],
    });
    expect(out.added.length).toBeGreaterThan(0);
  });

  test('a vocabulary from the index is what supplies the terms', () => {
    const out = expandQuery('как устроен кеш эмбеддингов', id, {
      vocabulary: ['эмбеддинг', 'кеш', 'sqlite', 'вектор'],
    });
    expect(out.query).toContain('как устроен кеш эмбеддингов');
    // 🔴 Terms already IN the question are never added. (Asserting that
    // each added term appears once in the final query is wrong: "кеш"
    // is in both the question and the vocabulary, so it legitimately
    // appears twice while never having been added.)
    expect(out.added).not.toContain('кеш');
    expect(out.added.length).toBeGreaterThan(0);
  });

  test('🔴 with no vocabulary it is a no-op, not a crash', () => {
    // The hook calls this on every prompt; an index too small to supply
    // a vocabulary must cost nothing at all.
    const out = expandQuery('что угодно', id, {});
    expect(out.query).toBe('что угодно');
    expect(out.added).toEqual([]);
  });

  test('the built-in rules still fire, so the first corpus does not regress', () => {
    // 🔴 The positive control for "this did not break what worked". The
    // insurance dictionary measured MRR 0.77 -> 0.94 on that corpus and
    // is kept; it is simply no longer the only source.
    const out = expandQuery('сколько я плачу при аварии', id, {});
    expect(out.added.length).toBeGreaterThan(0);
  });
});

// ---------- the vocabulary the index supplies ----------

import { relatedTerms } from '../src/cli/search.ts';
import { BM25 } from '../src/core/lexical.mjs';

describe('relatedTerms', () => {
  const corpus: Array<[string, string]> = [
    ['a', 'git ls-remote не мог прочитать имя пользователя: нужен credential helper и токен'],
    ['b', 'credential helper настроен для обоих аккаунтов, токен больше не нужен в URL'],
    ['c', 'рецепт борща: свёкла, капуста, чернослив, варить сорок минут'],
    ['d', 'погода в Барселоне на выходные солнечная, двадцать градусов'],
  ];

  const index = (): BM25 => {
    const b = new BM25();
    for (const [id, text] of corpus) b.add(id, text);
    return b;
  };

  test('🔴 terms come from the documents the question already matches', () => {
    const terms = relatedTerms(index(), 'почему git ls-remote не читал имя пользователя', 2, 5);
    // `credential`/`helper`/`токен` co-occur with the question's words;
    // борщ and Барселона do not.
    expect(terms.length).toBeGreaterThan(0);
    expect(terms.some((t) => ['credential', 'helper', 'токен'].includes(t))).toBe(true);
    expect(terms).not.toContain('борща');
    expect(terms).not.toContain('барселоне');
  });

  test('🔴 a question matching nothing yields nothing, not noise', () => {
    // The positive control: without this, feedback invents terms for
    // junk and makes the junk problem WORSE, not better.
    const terms = relatedTerms(index(), 'квантовая хромодинамика кварков', 2, 5);
    expect(terms).toEqual([]);
  });

  test('an empty index is not a crash', () => {
    expect(relatedTerms(new BM25(), 'что угодно', 2, 5)).toEqual([]);
  });
});
