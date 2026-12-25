// Splitting text into chunks with EXACT coordinates in the source.
//
// Coordinates are not metadata but the essence: they are what
// highlights a citation in the file, and an error in start/end means a
// citation showing the wrong text. That is why the invariant
// "text === source.slice(start, end)" is checked by a test on EVERY
// chunk, not on a sample.
//
// Boundaries are cut along sentences rather than characters: breaking
// mid-phrase spoils both the embedding (E5 was trained on coherent
// passages) and the citation.
//
// Overlap is needed because the answer often sits on a seam: the
// question "what is the deductible in an accident" and the answer
// "...the deductible amounts to 300 euro" can land in different chunks,
// and without overlap neither would be found.

/** @typedef {import('./types.js').Chunk} Chunk */

/**
 * Sentence boundaries for Russian and English.
 *
 * Abbreviations ("i.e.", "Mr.", "etc.") create false boundaries, so a
 * full stop counts as the end of a sentence only when it is followed by
 * a space AND the next non-space character is a capital letter, a digit
 * or a quote/dash. This is a heuristic: it deliberately errs towards a
 * LONGER sentence, because run-together sentences are harmless for
 * search while one broken at "i.e." is a junk chunk.
 *
 * @param {string} text
 * @returns {Array<[number, number]>} pairs of [start, end)
 */
export function sentences(text) {
  /** @type {Array<[number, number]>} */
  const out = [];
  let start = 0;
  const n = text.length;

  for (let i = 0; i < n; i++) {
    const ch = text[i];
    if (ch !== '.' && ch !== '!' && ch !== '?' && ch !== '\n') continue;

    // A run of marks ("?!..") — swallow it whole
    let j = i;
    while (j + 1 < n) {
      const next = text[j + 1];
      if (next === '.' || next === '!' || next === '?') j++;
      else break;
    }

    if (ch === '\n') {
      // A blank line is a reliable paragraph boundary
      const after = text[j + 1];
      if (after === '\n' || j + 1 >= n) {
        let end = j + 1;
        while (end < n && (text[end] === '\n' || text[end] === '\r')) end++;
        if (end > start) out.push([start, end]);
        start = end;
        i = end - 1;
        continue;
      }
      continue; // a single newline does not count as a boundary
    }

    // A space after the mark is required
    const after = text[j + 1];
    if (after !== undefined && !/\s/.test(after)) continue;

    // The next significant character
    let k = j + 1;
    while (k < n) {
      const c = text[k];
      if (c === undefined || !/\s/.test(c)) break;
      k++;
    }
    const nextCh = text[k];
    const opensNew =
      k >= n ||
      (nextCh !== undefined &&
        (nextCh === nextCh.toUpperCase() && nextCh !== nextCh.toLowerCase() ||
          /[0-9«"'\-—(\[]/.test(nextCh)));
    if (!opensNew) continue;

    const end = j + 1;
    if (end > start) out.push([start, end]);
    start = end;
    i = end - 1;
  }

  if (start < n) out.push([start, n]);
  return out;
}

/**
 * Cuts spans longer than the limit into parts that do not exceed it.
 *
 * The boundary is searched for at the nearest space backwards so a word
 * is not torn in half; when there is no space within the span (a
 * minified file is exactly that case) it is cut in place. A surrogate
 * pair is never split: otherwise half a character would end up in the
 * chunk.
 *
 * @param {string} text
 * @param {Array<[number, number]>} spans
 * @param {number} limit
 * @returns {Array<[number, number]>}
 */
function boundSpans(text, spans, limit) {
  /** @type {Array<[number, number]>} */
  const out = [];
  for (const span of spans) {
    let [s, e] = span;
    while (e - s > limit) {
      let cut = s + limit;
      // look for a space in the last quarter of the span — further back makes no sense
      const floor = s + Math.floor(limit * 0.75);
      let probe = cut;
      while (probe > floor && !/\s/.test(text[probe - 1] ?? '')) probe--;
      if (probe > floor) cut = probe;
      // do not tear a surrogate pair apart
      const code = text.charCodeAt(cut);
      if (code >= 0xdc00 && code <= 0xdfff) cut++;
      out.push([s, cut]);
      s = cut;
    }
    if (e > s) out.push([s, e]);
  }
  return out;
}

/**
 * Markdown headings with the offset each one starts at.
 *
 * 🔴 THE HEADING IS WHAT THE BODY OFTEN DOES NOT REPEAT. Measured on a
 * real base of 21 416 chunks: when the query is a section title whose
 * words are absent from the body, the correct chunk was not found at
 * all — the word index cannot see the title, and the embedder ranked it
 * 204th or worse. Carried into the LEXICAL arm, the same targets came
 * back at BM25 rank 1-12 while a control group stayed byte-identical.
 *
 * It is METADATA: text/start/end keep describing a verbatim slice, so
 * citations are untouched. Only what BM25 indexes changes.
 *
 * @param {string} text
 * @returns {Array<{offset: number, title: string}>}
 */
function headingsOf(text) {
  /** @type {Array<{offset: number, title: string}>} */
  const out = [];
  const re = /^#{1,6}[ \t]+(.+?)[ \t]*$/gm;
  for (let m = re.exec(text); m !== null; m = re.exec(text)) {
    const title = (m[1] ?? '').trim();
    // A transcript's own anchors (`## [p. 3]`, `## [05:10-05:40]`) are
    // coordinates, not topics: as context they would be noise.
    if (title && !/^\[(p\. *\d+|\d{1,2}:\d{2})/.test(title)) {
      out.push({ offset: m.index, title });
    }
  }
  return out;
}

/**
 * Splits text into chunks of the target size, with overlap.
 *
 * @param {string} text
 * @param {object} [opts]
 * @param {string} [opts.path] file path — goes into the chunk id
 * @param {number} [opts.target] target size in characters
 * @param {number} [opts.overlap] overlap in characters
 * @param {(offset: number) => number | undefined} [opts.pageAt] page number by offset
 * @param {number} [opts.minChunks] into how many parts to split a short document
 * @returns {Chunk[]}
 */
export function chunkText(text, opts = {}) {
  const {
    path = '',
    target = 900,
    overlap = 150,
    pageAt,
    minChunks = 3,
  } = opts;

  if (overlap >= target) {
    throw new Error(`overlap ${overlap} >= target size ${target}`);
  }

  /** @type {Chunk[]} */
  const out = [];
  const sents = sentences(text);
  if (sents.length === 0) return out;

  const headings = headingsOf(text);
  /**
   * The last heading that opens at or before `pos`.
   * @param {number} pos
   * @returns {string}
   */
  const headingAt = (pos) => {
    let title = '';
    for (const h of headings) {
      if (h.offset > pos) break;
      title = h.title;
    }
    return title;
  };

  // 🔴 A short document fits into target entirely and becomes ONE
  // chunk — then search cannot tell the paragraph about the deductible
  // from the one about intoxication, and the whole point of chunking is
  // lost. Spotted on a real 496-character file with target=900: one
  // chunk for the entire contract, and ranking answered a question
  // about payment with the holiday policy. For such documents the
  // target size is reduced so that at least minChunks parts come out.
  let effectiveTarget = target;
  if (sents.length >= minChunks && text.length < target * minChunks) {
    effectiveTarget = Math.max(120, Math.ceil(text.length / minChunks));
  }
  const effectiveOverlap = Math.min(overlap, Math.floor(effectiveTarget / 3));

  // 🔴 ONE "SENTENCE" CAN BE THE SIZE OF THE WHOLE FILE: minified CSS,
  // JSON on a single line, a dump without a single full stop. Then
  // exactly one chunk came out, covering the entire document, and the
  // embedder crashed with
  //   RangeError: Maximum call stack size exceeded
  //     at encode (transformers...) <- the tokenizer, BEFORE truncation
  // Caught on a real styles.txt: 3,768,404 characters on one line, 1
  // chunk. The crash killed the whole indexing run, not one file.
  //
  // Truncation inside the model would not have helped at all here: the
  // stack overflows earlier, during tokenisation. The chunker is the
  // one that has to hold the boundary.
  const bounded = boundSpans(text, sents, effectiveTarget);

  let i = 0;
  let ord = 0;
  while (i < bounded.length) {
    const first = bounded[i];
    if (!first) break;
    const start = first[0];
    let end = first[1];
    let j = i;

    // Collect sentences while we still fit into target
    while (j + 1 < bounded.length) {
      const next = bounded[j + 1];
      if (!next) break;
      if (next[1] - start > effectiveTarget) break;
      end = next[1];
      j++;
    }

    const raw = text.slice(start, end);
    const trimmed = raw.trim();
    const lastOut = out[out.length - 1];
    const isRepeat = lastOut !== undefined && lastOut.text === trimmed;
    if (trimmed.length > 0 && !isRepeat) {
      // The coordinates are adjusted for the trimmed whitespace,
      // otherwise the citation would highlight extra newlines
      const lead = raw.length - raw.trimStart().length;
      const realStart = start + lead;
      const realEnd = realStart + trimmed.length;
      /** @type {Chunk} */
      const chunk = {
        id: `${path}#${ord}`,
        path,
        text: trimmed,
        start: realStart,
        end: realEnd,
        ord,
      };
      const page = pageAt ? pageAt(realStart) : undefined;
      if (page !== undefined) chunk.page = page;
      const heading = headingAt(realStart);
      if (heading) chunk.heading = heading;
      out.push(chunk);
      ord++;
    }

    if (j + 1 >= bounded.length) break;

    // Step back by overlap characters — but at least one sentence
    // forward, otherwise the loop gets stuck on a long sentence.
    //
    // 🔴 DUPLICATES USED TO BE BORN HERE: the step back could return i
    // to the position the previous chunk already started from, and the
    // next iteration collected EXACTLY THE SAME range. On a real file 4
    // of 22 chunks turned out byte-for-byte identical ([161:322]
    // twice). In the results they took two of five places with the same
    // score, pushing useful results out — and that is precisely what
    // made the hybrid worse than pure E5.
    let back = j;
    let acc = 0;
    while (back > i) {
      const s = bounded[back];
      if (!s) break;
      acc += s[1] - s[0];
      if (acc >= effectiveOverlap) break;
      back--;
    }
    const nextI = Math.max(i + 1, back);
    // Protection against a repeat: when the new position would give
    // the same range that has already been emitted, move on.
    i = nextI;
    const peek = bounded[i];
    if (peek && peek[0] === start) i = Math.min(i + 1, bounded.length);
  }

  return out;
}

/**
 * Checking the invariant: a chunk's text matches the slice of the
 * source. Used both in the tests and as a guard during indexing —
 * broken coordinates have to fail immediately instead of surfacing as a
 * wrong citation a month later.
 *
 * @param {string} source
 * @param {Chunk[]} chunks
 * @returns {string[]} descriptions of the mismatches (empty = all correct)
 */
export function verifyOffsets(source, chunks) {
  /** @type {string[]} */
  const bad = [];
  for (const c of chunks) {
    const slice = source.slice(c.start, c.end);
    if (slice !== c.text) {
      bad.push(
        `${c.id}: [${c.start},${c.end}) yields ${JSON.stringify(slice.slice(0, 40))}, ` +
        `while the chunk holds ${JSON.stringify(c.text.slice(0, 40))}`,
      );
    }
  }
  return bad;
}
