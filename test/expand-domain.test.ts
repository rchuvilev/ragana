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

  test('🔴 a weak top match expands to nothing, however many docs agree', () => {
    // 🔴 BETTER TERMS MADE THE JUNK PROBLEM WORSE, MEASURED. Filtering
    // digits and demanding agreement lifted R@1 65%->70% and MRR
    // 0.692->0.725, but junk silence fell 70%->30%: the terms got good
    // enough that nonsense found company. BM25 separates the two
    // cleanly on the real corpus — true questions score 23.5-36.7 at
    // rank 1, junk 9.5-14.5 — so feedback must refuse to run at all
    // when nothing was really found.
    // 🔴 PROVEN BY BREAKING IT. A first version used a junk query whose
    // every foreign word was <= 2 chars or absent, so it stayed empty
    // even with the gate disabled — green for the wrong reason. The
    // junk query below shares REAL, long, indexed words ("конвейер",
    // "буфер"), so BM25 ranks documents for it and feedback would hand
    // back terms; only the vocabulary gate stops it.
    const b = new BM25();
    // Two documents that agree on "уплотнение" and "прокладка", so
    // there IS something to expand with...
    b.add('t1', 'конвейер буфер уплотнение прокладка фланец');
    b.add('t2', 'конвейер буфер уплотнение прокладка муфта');
    // ...inside a corpus large enough that those terms stay rare.
    for (let i = 0; i < 30; i += 1) {
      b.add(`d${i}`, `посторонний документ ${i} без общих слов вовсе`);
    }

    // The positive control FIRST: on this corpus a known question does
    // expand, so an empty result below is the gate and not a corpus
    // that could never expand anything.
    expect(relatedTerms(b, 'конвейер буфер').length).toBeGreaterThan(0);

    // Same corpus, same two indexed words, but 3 of 5 terms are
    // foreign (0.40) — below the gate, so: nothing.
    expect(relatedTerms(b, 'конвейер буфер черносливом борща карбонара')).toEqual([]);
  });

  // 🔴 THE FOUR-DOCUMENT CORPUS ABOVE CANNOT CATCH WHAT BROKE. There,
  // junk shares no token with anything, so feedback stays silent by
  // luck. Measured on the real 3292-chunk corpus, the same code
  // returned ["hook","junk","байт"] for "рецепт борща с черносливом"
  // and ["2","4","5","http"] for a true question: R@1 65%->55% and
  // junk silence 70%->50%. These guard the two causes.
  describe('on a corpus where everything shares common words', () => {
    // 🔴 THE QUERY MUST NOT CONTAIN THE NOISE IT IS BEING TESTED FOR.
    // A first version put "в и на 2 4 5" in the query too; the two
    // tests below passed because those tokens were skipped as "already
    // in the query", not because any filter rejected them. `analyze`
    // does NO stop-word or digit removal — verified directly:
    // analyze('2 4 5 http в и на не') returns all eight tokens.
    const noisy = (): BM25 => {
      const b = new BM25();
      for (let i = 0; i < 40; i += 1) {
        b.add(`n${i}`, `в и на не ${i} 2 4 5 заметка про конвейер сжатия байт`);
      }
      return b;
    };

    test('🔴 a digit is never offered as a related term', () => {
      // 🔴 PROVEN BY BREAKING IT. The `noisy()` corpus alone does NOT
      // guard the digit filter: disabling the filter left this green,
      // because the agreement threshold happened to drop those digits
      // anyway. A digit must be made to pass EVERY other test —
      // shared by the top documents, rare in the corpus — so that the
      // digit check is the only thing standing between it and the
      // query.
      const b = new BM25();
      // "буфер" is the control: it sits in exactly the same place as
      // the digit — shared by both top documents, rare overall — so
      // the two are separated by nothing except being a digit.
      b.add('x', 'конвейер сжатия 307200 буфер гамма');
      b.add('y', 'конвейер сжатия 307200 буфер дельта');
      for (let i = 0; i < 20; i += 1) {
        b.add(`f${i}`, `посторонний текст номер ${i} без общих слов`);
      }
      const terms = relatedTerms(b, 'конвейер сжатия', 3, 6);
      expect(terms.filter((t) => /^\d+$/.test(t))).toEqual([]);
      // The positive control: a WORD in exactly the same position is
      // offered, so the empty result above is the filter at work and
      // not a corpus that yields nothing.
      expect(terms.length).toBeGreaterThan(0);
    });

    test('🔴 a term carrying no meaning is never offered', () => {
      const terms = relatedTerms(noisy(), 'заметка про конвейер', 3, 4);
      for (const stop of ['в', 'и', 'на', 'не']) {
        expect(terms).not.toContain(stop);
      }
    });

    test('🔴 a term seen in only ONE of the top documents is not enough', () => {
      // With n > 0 any word from any single top document qualified,
      // and ties were then broken ALPHABETICALLY — which is exactly
      // why digits won. Require co-occurrence instead.
      const b = new BM25();
      b.add('x', 'сборка hook уникальноеслово альфа');
      b.add('y', 'сборка hook общееслово');
      b.add('z', 'сборка hook общееслово');
      // 🔴 FILLER IS LOAD-BEARING, NOT PADDING. With only those three
      // documents the answer is [] and the test fails for the wrong
      // reason: "общееслово" is in 2 of 3, i.e. 67% of the corpus, so
      // the >50%-is-uninformative cutoff drops it. A term can only be
      // "shared by the top documents yet rare overall" if there IS an
      // overall to be rare in.
      for (let i = 0; i < 9; i += 1) {
        b.add(`f${i}`, `посторонний документ номер ${i} без общих слов`);
      }
      // BM25 stems: "общееслово" is indexed as "общееслов".
      const terms = relatedTerms(b, 'сборка hook', 3, 4);
      expect(terms).toContain('общееслов');
      expect(terms.some((t) => t.startsWith('уникальноеслов'))).toBe(false);
    });
  });
});
