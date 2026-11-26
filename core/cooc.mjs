// The co-occurrence vocabulary — the core version.
//
// The same logic as in src/cooccurrence.ts, but on top of the KvStore
// contract instead of bun:sqlite. That is what makes it work in the
// browser too, where there is no SQLite: Bun substitutes the SQLite
// store, the browser IndexedDB.
//
// 🔴 MEASUREMENT ON A SMALL CORPUS REFUTED THE EXPECTATION (11
// questions, 21 chunks, 287 terms):
//   no expansion                 R@1 7/11  MRR 0.82
//   rules (heuristic)            R@1 9/11  MRR 0.89
//   rules + corpus vocabulary    R@1 8/11  MRR 0.85  <- WORSE
// The reason: at that volume the statistics cannot tell a term from a
// function word, and the vocabulary kept adding "amounts to", "is
// provided" — they really do stand nearby, but instead of narrowing the
// search they blur the query.
// So the vocabulary is enabled by an explicit flag, not by default.

import { analyze } from './lexical.mjs';
import { packJson, unpackJson } from './kv.mjs';

/** Key prefixes: one store is shared between subsystems. */
const P_PAIR = 'cooc:p:';
const P_FREQ = 'cooc:f:';

/** Terms that carry no meaning and only add noise to the links. */
const STOP = new Set([
  'и', 'в', 'на', 'с', 'по', 'не', 'а', 'о', 'от', 'за', 'из', 'к', 'до',
  'для', 'при', 'или', 'что', 'как', 'то', 'же', 'бы', 'ли', 'все', 'это',
  'его', 'их', 'ее', 'был', 'быть', 'есть',
  'the', 'a', 'an', 'of', 'in', 'on', 'to', 'for', 'and', 'or', 'is', 'are',
]);

/**
 * @typedef {object} Related
 * @property {string} term
 * @property {number} score how strongly it is linked: 0..1
 */

export class Cooc {
  /** @param {import('./kv.mjs').KvStore} kv */
  constructor(kv) {
    this.kv = kv;
    /** @type {Map<string, number>} pairs accumulated before the flush */
    this.pendingPairs = new Map();
    /** @type {Map<string, number>} accumulated frequencies */
    this.pendingFreq = new Map();
  }

  /**
   * Accounts for one chunk.
   *
   * The window is the whole chunk: they are cut along sentences anyway,
   * i.e. they represent one coherent thought. Pairs are stored BOTH
   * WAYS, otherwise the query "what stands next to X" would depend on
   * the order within the pair.
   *
   * @param {string} text
   */
  add(text) {
    const terms = [...new Set(analyze(text))]
      .filter((t) => t.length >= 4 && !STOP.has(t));
    if (terms.length < 2) return;

    for (const t of terms) {
      this.pendingFreq.set(t, (this.pendingFreq.get(t) ?? 0) + 1);
    }
    for (let i = 0; i < terms.length; i++) {
      for (let j = i + 1; j < terms.length; j++) {
        const a = terms[i], b = terms[j];
        if (a === undefined || b === undefined) continue;
        const k1 = `${a}\u0000${b}`;
        const k2 = `${b}\u0000${a}`;
        this.pendingPairs.set(k1, (this.pendingPairs.get(k1) ?? 0) + 1);
        this.pendingPairs.set(k2, (this.pendingPairs.get(k2) ?? 0) + 1);
      }
    }
  }

  /**
   * Writes what has accumulated.
   *
   * In a batch rather than pair by pair: a document yields thousands of
   * pairs, and per-operation writes to IndexedDB cost seconds.
   *
   * @returns {Promise<void>}
   */
  async flush() {
    if (this.pendingPairs.size === 0 && this.pendingFreq.size === 0) return;

    for (const [key, n] of this.pendingPairs) {
      const dbKey = P_PAIR + key;
      const existing = await this.kv.get(dbKey);
      const prev = existing ? Number(unpackJson(existing)) : 0;
      await this.kv.set(dbKey, packJson(prev + n));
    }
    for (const [term, n] of this.pendingFreq) {
      const dbKey = P_FREQ + term;
      const existing = await this.kv.get(dbKey);
      const prev = existing ? Number(unpackJson(existing)) : 0;
      await this.kv.set(dbKey, packJson(prev + n));
    }

    this.pendingPairs.clear();
    this.pendingFreq.clear();
  }

  /**
   * Terms that frequently occur next to the given one.
   *
   * The score is the share of joint appearances count(a,b)/count(a) and
   * not PMI: PMI overvalues rare pairs, while we need stable
   * combinations.
   *
   * @param {string} term
   * @param {number} [limit]
   * @param {number} [minScore]
   * @returns {Promise<Related[]>}
   */
  async related(term, limit = 4, minScore = 0.45) {
    const stemmed = analyze(term)[0];
    if (!stemmed) return [];

    const ownRaw = await this.kv.get(P_FREQ + stemmed);
    const own = ownRaw ? Number(unpackJson(ownRaw)) : 0;
    // A term seen once or twice produces accidental links
    if (own < 3) return [];

    /** @type {Related[]} */
    const found = [];
    for await (const [key, value] of this.kv.scan(P_PAIR + stemmed + '\u0000')) {
      const other = key.slice((P_PAIR + stemmed + '\u0000').length);
      if (!other) continue;
      const score = Number(unpackJson(value)) / own;
      if (score >= minScore) found.push({ term: other, score });
    }

    return found.sort((a, b) => b.score - a.score).slice(0, limit);
  }

  /**
   * Expands a query with terms from the corpus.
   *
   * @param {string} query
   * @param {number} [perTerm]
   * @param {number} [total]
   * @returns {Promise<string[]>}
   */
  async expand(query, perTerm = 2, total = 6) {
    const queryTerms = analyze(query).filter((t) => t.length >= 4 && !STOP.has(t));
    const have = new Set(queryTerms);
    /** @type {string[]} */
    const added = [];

    for (const t of queryTerms) {
      for (const r of await this.related(t, perTerm)) {
        if (have.has(r.term) || added.includes(r.term)) continue;
        added.push(r.term);
        if (added.length >= total) return added;
      }
    }
    return added;
  }

  /** @returns {Promise<{terms: number, pairs: number}>} */
  async stats() {
    return {
      terms: await this.kv.count(P_FREQ),
      pairs: await this.kv.count(P_PAIR),
    };
  }

  /** @returns {Promise<void>} */
  async clear() {
    this.pendingPairs.clear();
    this.pendingFreq.clear();
    await this.kv.clear(P_PAIR);
    await this.kv.clear(P_FREQ);
  }
}
