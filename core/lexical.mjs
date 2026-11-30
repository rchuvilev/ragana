// BM25 lexical search + a light Russian stemmer.
//
// Why have it at all when there are embeddings: BM25 finds EXACT
// matches that a vector blurs — numbers ("77-AB"), amounts ("300
// euro"), proper names, rare terms. Measured 2026-11-22: BM25 alone
// 4/12 R@1, E5 8/12, but their FUSION gives 8/12 R@1 with R@3 11/12
// against 10/12 — that is, BM25 pulls out what the vector does not see,
// and vice versa.
//
// 🔴 THE MAIN TRAP, which cost an entire measurement (2026-11-22):
//    `\b` in JS is defined through [A-Za-z0-9_] and DOES NOT WORK WITH
//    CYRILLIC.
//    /\b(зуб)/i.test('зуб заболел') === false
//    Because of that 17 synonym rules silently never fired, and the
//    measurement showed "query rewriting gives no gain" (0/12 changes).
//    So there is NOT a single `\b` here: tokenisation goes through
//    \p{L}\p{N} with the u flag, and that is checked by a test on
//    Cyrillic.

/**
 * Tokenisation: runs of letters/digits, lowercased.
 * Through \p{L} and not [a-z], otherwise Cyrillic simply falls out.
 *
 * @param {string} text
 * @returns {string[]}
 */
export function tokenize(text) {
  const out = [];
  const re = /[\p{L}\p{N}]+/gu;
  let m;
  while ((m = re.exec(text)) !== null) {
    const t = m[0].toLowerCase();
    if (t.length > 0) out.push(t);
  }
  return out;
}

// Russian endings. They are SORTED BY LENGTH at initialisation: the
// order in the literal is unreliable, and a short suffix checked before
// a long one cuts the wrong thing ("сервисной" -> "сервисно" instead of
// "сервисн", because "й" fired before "ой"). That was a real bug,
// caught by a pairwise test over word forms.
const SUFFIXES = [
  // participles and verbal forms
  'ованиями', 'ованиям', 'ованием', 'ованные', 'ованных', 'ованная',
  'ующий', 'ающий', 'ящий', 'ющий', 'вшись', 'вшийся', 'вшая',
  // nouns
  'остью', 'остей', 'остям', 'ости', 'ость',
  'ениями', 'аниями', 'ениям', 'аниям', 'ением', 'анием',
  'ения', 'ание', 'ания', 'ению', 'анию', 'ении', 'ании', 'ение',
  'иями', 'ями', 'ами', 'ием', 'ьев', 'ьем', 'ией', 'иям', 'иях',
  // adjectives — full forms
  'ыми', 'ими', 'ого', 'его', 'ому', 'ему', 'ую', 'юю',
  'ый', 'ий', 'ая', 'яя', 'ое', 'ее', 'ые', 'ие',
  'ой', 'ей', 'ым', 'им', 'ом', 'ем', 'ых', 'их',
  // case endings
  'ах', 'ях', 'ов', 'ев', 'ам', 'ям', 'ми', 'ою', 'ею', 'ью',
  'а', 'я', 'о', 'е', 'у', 'ю', 'ы', 'и', 'ь', 'й',
].sort((a, b) => b.length - a.length);

/**
 * A light suffix stemmer. Not a morphological analyser but ending
 * removal — enough for "франшиза"/"франшизы" and
 * "сервисная"/"сервисной" to land on the same token.
 *
 * Short words (<= 4 letters) are left alone: "дом" -> "д" would do more
 * harm than the matches would do good.
 *
 * @param {string} token
 * @returns {string}
 */
export function stem(token) {
  if (token.length <= 4) return token;
  for (const suf of SUFFIXES) {
    if (token.length - suf.length >= 4 && token.endsWith(suf)) {
      return token.slice(0, token.length - suf.length);
    }
  }
  return token;
}

/**
 * Tokenisation and stemming in one operation.
 * @param {string} text
 * @returns {string[]}
 */
export function analyze(text) {
  return tokenize(text).map(stem);
}

/**
 * The BM25 index.
 *
 * The parameters k1=1.2, b=0.75 are the standard ones. b controls the
 * penalty for document length; for chunks of roughly equal length it
 * barely matters, but it is kept because PDF pages and short notes live
 * side by side.
 */
export class BM25 {
  /**
   * @param {object} [opts]
   * @param {number} [opts.k1]
   * @param {number} [opts.b]
   */
  constructor({ k1 = 1.2, b = 0.75 } = {}) {
    this.k1 = k1;
    this.b = b;
    /** @type {string[]} */
    this.ids = [];
    /** @type {number[]} */
    this.lengths = [];
    /**
     * term -> parallel arrays of document indices and frequencies.
     *
     * 🔴 THIS WAS `Map<string, Map<number, number>>` AND COST 218 MB on
     * a real base: 1 169 784 postings across 46 277 terms, i.e. 186
     * bytes per posting, because every one of them is a Map entry with
     * a boxed key and value. Parallel arrays hold the same data in
     * about a tenth of that, and the access pattern never needed a map:
     * `add` only ever appends (a document is added once, and its terms
     * are deduplicated before they get here), while `search` wants the
     * document count and a linear walk.
     *
     * @type {Map<string, { docs: number[], freqs: number[] }>}
     */
    this.postings = new Map();
    this.totalLength = 0;
  }

  get size() {
    return this.ids.length;
  }

  get avgLength() {
    return this.size === 0 ? 0 : this.totalLength / this.size;
  }

  /**
   * @param {string} id
   * @param {string} text
   * @returns {number} the document's index
   */
  add(id, text) {
    const terms = analyze(text);
    const docIndex = this.ids.length;
    this.ids.push(id);
    this.lengths.push(terms.length);
    this.totalLength += terms.length;

    /** @type {Map<string, number>} */
    const freq = new Map();
    for (const t of terms) freq.set(t, (freq.get(t) ?? 0) + 1);

    for (const [term, f] of freq) {
      let p = this.postings.get(term);
      if (!p) {
        p = { docs: [], freqs: [] };
        this.postings.set(term, p);
      }
      // An append, not an overwrite: docIndex grows with every document
      // and `freq` has already collapsed repeated terms, so the same
      // (term, document) pair cannot arrive twice. The test "df counts
      // DOCUMENTS, not occurrences" is what guards that.
      p.docs.push(docIndex);
      p.freqs.push(f);
    }
    return docIndex;
  }

  /**
   * Removes documents by a predicate and REBUILDS the index.
   *
   * A rebuild rather than a tombstone: otherwise idf is computed over
   * dead documents and ranking drifts the more, the more was removed.
   *
   * @param {(id: string) => boolean} pred
   * @param {(id: string) => string | undefined} getText how to get the text of the survivors
   * @returns {number} how many were removed
   */
  removeWhere(pred, getText) {
    const keep = this.ids.filter((id) => !pred(id));
    const removed = this.ids.length - keep.length;
    if (removed === 0) return 0;

    this.ids = [];
    this.lengths = [];
    this.postings = new Map();
    this.totalLength = 0;
    for (const id of keep) {
      const text = getText(id);
      if (text !== undefined) this.add(id, text);
    }
    return removed;
  }

  /**
   * @param {string} query
   * @param {number} [k]
   * @returns {import('../types/index.js').Hit[]}
   */
  search(query, k = 5) {
    if (this.size === 0) return [];
    const terms = analyze(query);
    if (terms.length === 0) return [];

    const avg = this.avgLength;
    /** @type {Map<number, number>} */
    const scores = new Map();

    for (const term of terms) {
      const p = this.postings.get(term);
      if (!p) continue;
      const df = p.docs.length;
      // idf with +1 inside the logarithm — it never goes negative on frequent terms
      const idf = Math.log(1 + (this.size - df + 0.5) / (df + 0.5));
      for (let j = 0; j < df; j++) {
        const doc = p.docs[j] ?? 0;
        const f = p.freqs[j] ?? 0;
        const len = this.lengths[doc] ?? 0;
        const norm = this.k1 * (1 - this.b + (this.b * len) / (avg || 1));
        const add = idf * ((f * (this.k1 + 1)) / (f + norm));
        scores.set(doc, (scores.get(doc) ?? 0) + add);
      }
    }

    return [...scores.entries()]
      .map(([index, score]) => ({ index, id: this.ids[index] ?? '', score }))
      .sort((a, b) => b.score - a.score)
      .slice(0, k);
  }
}
