import { test } from 'node:test';
import assert from 'node:assert/strict';
import { sentences, chunkText, verifyOffsets } from '../src/core/chunk.mjs';

const POLICY = `Договор страхования номер 77-АБ.
Франшиза по каждому страховому случаю составляет 300 евро. Если ущерб меньше франшизы, выплата не производится.

Сервисная служба работает круглосуточно. Телефон указан на обороте полиса, т.е. на второй странице.
Страховое покрытие не распространяется на случаи управления транспортным средством в состоянии алкогольного опьянения.`;

test('sentence boundaries cover the text WITHOUT gaps or overlaps', () => {
  const s = sentences(POLICY);
  assert.ok(s.length > 1, 'the text is split');
  assert.equal(s[0]?.[0], 0, 'it starts at zero');
  assert.equal(s[s.length - 1]?.[1], POLICY.length, 'it ends at the text length');
  for (let i = 1; i < s.length; i++) {
    assert.equal(s[i - 1]?.[1], s[i]?.[0], `a gap/overlap at boundary ${i}`);
  }
});

test('🔴 "т.е." НЕ считается концом предложения', () => {
  const t = 'Телефон на обороте, т.е. на второй странице. Далее новый текст.';
  const s = sentences(t);
  assert.equal(s.length, 2, `expected 2 sentences, got ${s.length}`);
  const first = s[0];
  assert.ok(first && t.slice(first[0], first[1]).includes('т.е.'), 'the abbreviation is inside');
});

test('a blank line is a paragraph boundary', () => {
  const s = sentences('Первый абзац\n\nВторой абзац');
  assert.equal(s.length, 2);
});

test('a single newline does NOT count as a boundary', () => {
  const s = sentences('строка один\nстрока два без точки');
  assert.equal(s.length, 1);
});

test('a run of marks "?!.." does not spawn empty sentences', () => {
  const s = sentences('Правда?! Да.');
  assert.equal(s.length, 2);
  assert.ok(s.every(([a, b]) => b > a), 'no empty ranges');
});

test('empty text and whitespace do not break it', () => {
  assert.deepEqual(sentences(''), []);
  assert.equal(chunkText('').length, 0);
  assert.equal(chunkText('   \n\n  ').length, 0, 'whitespace only -> no chunks');
});

test('🟢 THE INVARIANT: text === source.slice(start,end) for EVERY chunk', () => {
  const chunks = chunkText(POLICY, { path: 'polis.txt', target: 200, overlap: 50 });
  assert.ok(chunks.length > 1, 'several chunks came out');
  assert.deepEqual(verifyOffsets(POLICY, chunks), [], 'the coordinates are exact');
});

test('the invariant holds at different sizes', () => {
  for (const target of [80, 150, 400, 2000]) {
    const chunks = chunkText(POLICY, { path: 'p', target, overlap: Math.floor(target / 4) });
    assert.deepEqual(verifyOffsets(POLICY, chunks), [], `broke at target=${target}`);
  }
});

test('the chunks are neither empty nor whitespace only', () => {
  const chunks = chunkText(POLICY, { target: 120, overlap: 30 });
  for (const c of chunks) {
    assert.ok(c.text.trim().length > 0, `an empty chunk ${c.id}`);
    assert.equal(c.text, c.text.trim(), 'the text is trimmed at the edges');
  }
});

test('ord is sequential, the ids are unique', () => {
  const chunks = chunkText(POLICY, { path: 'doc.txt', target: 150, overlap: 40 });
  chunks.forEach((c, i) => assert.equal(c.ord, i, 'ord is in order'));
  assert.equal(new Set(chunks.map((c) => c.id)).size, chunks.length, 'the ids are unique');
  assert.ok(chunks[0]?.id.startsWith('doc.txt#'), 'the id contains the path');
});

test('🔴 the overlap is REALLY there: neighbouring chunks share text', () => {
  const chunks = chunkText(POLICY, { target: 200, overlap: 80 });
  assert.ok(chunks.length >= 2);
  let overlapping = 0;
  for (let i = 1; i < chunks.length; i++) {
    const prev = chunks[i - 1], cur = chunks[i];
    if (prev && cur && cur.start < prev.end) overlapping++;
  }
  // a positive control: without overlap this counter would be 0
  assert.ok(overlapping > 0, 'there is no overlap at any boundary');
});

test('without overlap the chunks butt together (a control for the previous test)', () => {
  const chunks = chunkText(POLICY, { target: 200, overlap: 0 });
  for (let i = 1; i < chunks.length; i++) {
    const prev = chunks[i - 1], cur = chunks[i];
    assert.ok(prev && cur && cur.start >= prev.start, 'the order is preserved');
  }
});

test('a very long sentence does not hang the loop', () => {
  const long = 'слово '.repeat(5000) + '.';
  const chunks = chunkText(long, { target: 300, overlap: 100 });
  assert.ok(chunks.length >= 1);
  assert.deepEqual(verifyOffsets(long, chunks), []);
});

test('text with no punctuation gives one chunk', () => {
  const t = 'просто текст без точек и переводов строки';
  const chunks = chunkText(t, { target: 1000, overlap: 100 });
  assert.equal(chunks.length, 1);
  assert.equal(chunks[0]?.text, t);
});

test('an overlap >= target is an explicit error', () => {
  assert.throws(() => chunkText(POLICY, { target: 100, overlap: 100 }), /overlap/);
});

test('pageAt fills in the page', () => {
  const chunks = chunkText(POLICY, { target: 150, overlap: 30, pageAt: (o) => (o < 150 ? 1 : 2) });
  assert.equal(chunks[0]?.page, 1);
  assert.ok(chunks.some((c) => c.page === 2), 'the second page occurs');
});

test('without pageAt the page field is absent', () => {
  const chunks = chunkText(POLICY, { target: 150, overlap: 30 });
  assert.equal(chunks[0]?.page, undefined);
});

test('verifyOffsets CATCHES a forgery (a positive control of the check)', () => {
  const chunks = chunkText(POLICY, { path: 'p', target: 200, overlap: 50 });
  assert.deepEqual(verifyOffsets(POLICY, chunks), [], 'clean to begin with');
  const broken = chunks.map((c, i) => (i === 0 ? { ...c, start: c.start + 3 } : c));
  const bad = verifyOffsets(POLICY, broken);
  assert.equal(bad.length, 1, 'a shift of 3 characters has to be caught');
});

test('the whole text is covered by the union of the chunks', () => {
  const chunks = chunkText(POLICY, { target: 200, overlap: 50 });
  const covered = new Array(POLICY.length).fill(false);
  for (const c of chunks) for (let i = c.start; i < c.end; i++) covered[i] = true;
  // only whitespace characters between chunks may stay uncovered
  const missed = [];
  for (let i = 0; i < POLICY.length; i++) {
    if (!covered[i] && !/\s/.test(POLICY[i] ?? '')) missed.push(i);
  }
  assert.deepEqual(missed, [], `significant characters are not covered: ${missed.slice(0, 5)}`);
});

test('🔴 the chunks are NOT DUPLICATED (the overlap step-back bug)', () => {
  // On a real file 4 of 22 chunks turned out byte-for-byte identical:
  // the step back by overlap returned i to the previous chunk's position,
  // and the next iteration collected EXACTLY THE SAME range. In the
  // results such twins took two of five places with the same score.
  const texts = [POLICY, 'Раз. Два. Три. Четыре. Пять. Шесть. Семь. Восемь.'];
  for (const src of texts) {
    for (const target of [80, 120, 200, 500, 900]) {
      for (const overlap of [0, 20, 50, 150]) {
        if (overlap >= target) continue;
        const chunks = chunkText(src, { path: 'd', target, overlap });
        const uniqueText = new Set(chunks.map((c) => c.text));
        assert.equal(uniqueText.size, chunks.length,
          `duplicates at target=${target} overlap=${overlap}`);
        const uniqueSpan = new Set(chunks.map((c) => `${c.start}:${c.end}`));
        assert.equal(uniqueSpan.size, chunks.length,
          `a repeated range at target=${target} overlap=${overlap}`);
      }
    }
  }
});

test('a short document is split instead of staying one chunk', () => {
  // at target=900 a text of 496 characters became ONE chunk, and search
  // could not tell one paragraph from another inside the same document
  const chunks = chunkText(POLICY, { path: 'd', target: 900, overlap: 150 });
  assert.ok(chunks.length >= 3, `only ${chunks.length} chunks came out`);
  assert.deepEqual(verifyOffsets(POLICY, chunks), [], 'the coordinates are intact');
});

test('🔴 a file WITHOUT sentence boundaries does not give one giant chunk', () => {
  // A real case: a 3.7 MB styles.txt on a single line, without a full
  // stop or a newline. Exactly one chunk came out, covering the whole
  // file, and the tokenizer crashed with "Maximum call stack size
  // exceeded" BEFORE any truncation, killing the entire indexing run.
  // The content is VARIED: on uniform content the duplicate guard would
  // fire and the test would be checking the wrong thing.
  let text = '';
  for (let i = 0; i < 50000; i++) text += String.fromCharCode(97 + (i % 26));
  const chunks = chunkText(text, { path: 'min.css', target: 900, overlap: 150 });
  assert.ok(chunks.length > 50, `there should be many chunks, got ${chunks.length}`);
  for (const c of chunks) {
    assert.ok(c.text.length <= 900, `chunk ${c.id} is ${c.text.length} long > 900`);
  }
  // the coordinates stay exact — otherwise a citation shows the wrong text
  assert.deepEqual(verifyOffsets(text, chunks), []);
});

test('a forced cut does not tear words or surrogate pairs', () => {
  const word = 'длинноеслово ';
  const text = word.repeat(300);           // there are spaces, the words are whole
  for (const c of chunkText(text, { target: 900, overlap: 150 })) {
    assert.ok(!c.text.startsWith('о '), `a word was torn: ${c.text.slice(0, 20)}`);
  }
  // an emoji is a surrogate pair: half a character in a chunk is unacceptable
  const emoji = '🙂'.repeat(2000);
  for (const c of chunkText(emoji, { target: 900, overlap: 150 })) {
    assert.ok(!/[\uD800-\uDBFF]$/.test(c.text), 'the chunk ends with half a pair');
    assert.ok(!/^[\uDC00-\uDFFF]/.test(c.text), 'the chunk starts with half a pair');
  }
});

test('🔴 a chunk carries the heading of the section it came from', () => {
  // MEASURED on a real base of 21 416 chunks: when the query is a
  // section title whose words do not appear in the body, the correct
  // chunk is not found at all — BM25 cannot see the title and the
  // embedder ranks it 204th or worse. Giving the LEXICAL arm the
  // heading moved those targets from "absent" to BM25 rank 1-12, and
  // left a control group byte-identical.
  //
  // The heading is metadata: text/start/end stay a verbatim slice, so
  // the citation is unaffected.
  const text = [
    '# Руководство',
    '',
    'Вводный абзац без заголовка секции, достаточно длинный чтобы стать отдельным куском текста для проверки.',
    '',
    '## Правило раскладки',
    '',
    'Данные, специфичные для одного репозитория, живут в его подкаталоге и нигде больше, это важно.',
    '',
    '## Чего сюда не класть',
    '',
    'Файлы с настройками доступа не коммитятся, потому что каталог общий для всех репозиториев.',
  ].join('\n');

  const chunks = chunkText(text, { path: 'guide.md', target: 120, overlap: 20 });
  assert.ok(chunks.length >= 3, `expected several chunks, got ${chunks.length}`);

  for (const c of chunks) {
    // the invariant that matters most survives the new field
    assert.equal(c.text, text.slice(c.start, c.end));
  }
  /** @param {string} needle */
  const headingOf = (needle) => {
    const hit = chunks.find((c) => c.text.includes(needle));
    assert.ok(hit, `no chunk contains ${needle}`);
    return hit.heading;
  };
  assert.equal(headingOf('специфичные для одного репозитория'), 'Правило раскладки');
  assert.equal(headingOf('не коммитятся'), 'Чего сюда не класть');
  // before the first sub-heading the document title is the context
  assert.equal(headingOf('Вводный абзац'), 'Руководство');
});
