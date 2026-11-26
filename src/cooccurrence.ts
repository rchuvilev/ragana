// A co-occurrence vocabulary of terms, built FROM THE CORPUS.
//
// WHY. Hard-coded expansion rules cover 50% of queries (measured on 14
// questions), and the failures are systematic: the vocabulary was put
// together for insurance and HR, so "warranty", "mortgage" or
// "acceptance certificate" will never be in it. Enumerating by hand
// cannot close that hole — there are endlessly many domains.
//
// THE SOLUTION. While indexing we count which terms stand NEXT TO each
// other in the user's documents. Then "mortgage" pulls in "rate",
// "term" and "repayment" by itself — with no rules at all, for any
// topic.
//
// The price: zero megabytes (a table in the same SQLite) and single
// milliseconds per query. For comparison, a query-rewriting model would
// cost +300 MB and seconds of generation.
//
// 🔴 MEASUREMENT ON A SMALL CORPUS REFUTED THE EXPECTATION (11
// questions, 21 chunks, 287 terms):
//   no expansion                 R@1 7/11  MRR 0.82
//   rules (heuristic)            R@1 9/11  MRR 0.89
//   rules + corpus vocabulary    R@1 8/11  MRR 0.85  <- WORSE
// The reason: at that volume the statistics cannot tell a term from a
// function word. The vocabulary kept adding "amounts to", "is
// provided", "annual" — they really do stand nearby, but instead of
// narrowing the search they blur the query. A specificity filter
// (1 - freq/total) did not help: with 287 terms they ALL look rare.
//
// THEREFORE the vocabulary is off by default and is enabled with the
// --cooc flag. On a corpus of thousands of documents the picture should
// change: there function words really do become frequent and get cut
// off. That is a hypothesis, and it has to be checked on a real
// archive, not on a demo set.

import { Database } from 'bun:sqlite';
import { analyze } from '../core/lexical.mjs';

/** Terms that carry no meaning and only add noise to the links. */
const STOP = new Set([
  'и', 'в', 'на', 'с', 'по', 'не', 'а', 'о', 'от', 'за', 'из', 'к', 'до',
  'для', 'при', 'или', 'что', 'как', 'то', 'же', 'бы', 'ли', 'все', 'это',
  'его', 'их', 'ее', 'был', 'быть', 'есть', 'был', 'etc',
  'the', 'a', 'an', 'of', 'in', 'on', 'to', 'for', 'and', 'or', 'is', 'are',
]);

export interface Related {
  term: string;
  /** How strongly it is linked to the original one: 0..1. */
  score: number;
}

export class Cooccurrence {
  private db: Database;

  constructor(dbFile: string) {
    this.db = new Database(dbFile, { create: true });
    this.db.exec('PRAGMA journal_mode = WAL');
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS cooc (
        a     TEXT NOT NULL,
        b     TEXT NOT NULL,
        count INTEGER NOT NULL,
        PRIMARY KEY (a, b)
      );
      CREATE TABLE IF NOT EXISTS term_freq (
        term  TEXT PRIMARY KEY,
        count INTEGER NOT NULL
      );
    `);
    // An index for fetching neighbours in order of decreasing linkage
    this.db.exec('CREATE INDEX IF NOT EXISTS idx_cooc_a ON cooc(a, count DESC)');
  }

  /** A full rebuild: called when the corpus has changed. */
  clear(): void {
    const tx = this.db.transaction(() => {
      this.db.run('DELETE FROM cooc');
      this.db.run('DELETE FROM term_freq');
    });
    tx();
  }

  /**
   * Accounts for one chunk.
   *
   * The window is the whole chunk rather than N neighbouring words:
   * chunks are already cut along sentences, i.e. they represent one
   * coherent thought. A narrower window would require tuning its size,
   * and the gain is not obvious.
   *
   * Pairs are stored BOTH WAYS: the query "which terms stand next to X"
   * has to work regardless of which one comes first in the pair.
   */
  private pending = new Map<string, number>();
  private pendingFreq = new Map<string, number>();

  add(text: string): void {
    const terms = [...new Set(analyze(text))]
      .filter((t) => t.length >= 4 && !STOP.has(t));
    if (terms.length < 2) return;

    for (const t of terms) {
      this.pendingFreq.set(t, (this.pendingFreq.get(t) ?? 0) + 1);
    }
    for (let i = 0; i < terms.length; i++) {
      for (let j = i + 1; j < terms.length; j++) {
        const a = terms[i]!, b = terms[j]!;
        this.pending.set(`${a}\u0000${b}`, (this.pending.get(`${a}\u0000${b}`) ?? 0) + 1);
        this.pending.set(`${b}\u0000${a}`, (this.pending.get(`${b}\u0000${a}`) ?? 0) + 1);
      }
    }

    // Flushing in batches: one INSERT per pair would mean tens of
    // thousands of operations per document, which on phone flash
    // storage costs seconds.
    if (this.pending.size > 20_000) this.flush();
  }

  /** Writes what has accumulated into the database. */
  flush(): void {
    if (this.pending.size === 0 && this.pendingFreq.size === 0) return;

    const upsertPair = this.db.prepare(
      `INSERT INTO cooc (a, b, count) VALUES (?, ?, ?)
       ON CONFLICT(a, b) DO UPDATE SET count = count + excluded.count`,
    );
    const upsertFreq = this.db.prepare(
      `INSERT INTO term_freq (term, count) VALUES (?, ?)
       ON CONFLICT(term) DO UPDATE SET count = count + excluded.count`,
    );

    const tx = this.db.transaction(() => {
      for (const [key, n] of this.pending) {
        const sep = key.indexOf('\u0000');
        upsertPair.run(key.slice(0, sep), key.slice(sep + 1), n);
      }
      for (const [term, n] of this.pendingFreq) upsertFreq.run(term, n);
    });
    tx();

    this.pending.clear();
    this.pendingFreq.clear();
  }

  /**
   * Terms that frequently occur next to the given one.
   *
   * The score is the share of joint appearances: count(a,b) / count(a).
   * This is not PMI: PMI overvalues rare pairs, while what matters to
   * us are the stable combinations worth adding to the query.
   */
  related(term: string, limit = 4, minScore = 0.45): Related[] {
    const stemmed = analyze(term)[0];
    if (!stemmed) return [];

    const own = this.db.query<{ count: number }, [string]>(
      'SELECT count FROM term_freq WHERE term = ?',
    ).get(stemmed)?.count ?? 0;
    // A term seen once or twice gives no statistics — its "links"
    // would be accidental.
    if (own < 3) return [];

    // 🔴 The total number of chunks is needed to filter out FUNCTION
    // words. Measurement showed the vocabulary adding "amounts to",
    // "is provided", "annual" — they really do stand nearby, but
    // instead of narrowing the search they blur the query, and MRR
    // dropped from 0.89 to 0.85.
    const totalDocs = this.db.query<{ n: number }, []>(
      'SELECT COUNT(DISTINCT term) AS n FROM term_freq',
    ).get()?.n ?? 1;

    const rows = this.db.query<{ b: string; count: number }, [string, number]>(
      'SELECT b, count FROM cooc WHERE a = ? ORDER BY count DESC LIMIT ?',
    ).all(stemmed, limit * 3);

    // The frequency of each candidate: a too frequent term is a function word.
    const freqOf = this.db.prepare<{ count: number }, [string]>(
      'SELECT count FROM term_freq WHERE term = ?',
    );

    return rows
      .map((r) => {
        const theirFreq = freqOf.get(r.b)?.count ?? 1;
        // The score is not just the share of joint appearances but
        // that share divided by how widespread the candidate is: a term
        // that appears almost everywhere is linked to EVERYTHING and is
        // therefore useless.
        const together = r.count / own;
        const specificity = 1 - theirFreq / totalDocs;
        return { term: r.b, score: together * specificity, raw: together };
      })
      .filter((r) => r.raw >= minScore && r.score >= 0.2)
      .sort((a, b) => b.score - a.score)
      .map(({ term, score }) => ({ term, score }))
      .slice(0, limit);
  }

  /**
   * Expands a query with terms from the corpus.
   *
   * Returns ONLY the added terms — the caller decides how to apply
   * them. Terms already present in the query are not duplicated.
   */
  expand(query: string, perTerm = 2, total = 6): string[] {
    const queryTerms = analyze(query).filter((t) => t.length >= 4 && !STOP.has(t));
    const have = new Set(queryTerms);
    const added: string[] = [];

    for (const t of queryTerms) {
      for (const r of this.related(t, perTerm)) {
        if (have.has(r.term) || added.includes(r.term)) continue;
        added.push(r.term);
        if (added.length >= total) return added;
      }
    }
    return added;
  }

  stats(): { terms: number; pairs: number } {
    return {
      terms: this.db.query<{ n: number }, []>(
        'SELECT COUNT(*) AS n FROM term_freq',
      ).get()?.n ?? 0,
      pairs: this.db.query<{ n: number }, []>(
        'SELECT COUNT(*) AS n FROM cooc',
      ).get()?.n ?? 0,
    };
  }

  close(): void {
    this.flush();
    this.db.close();
  }
}
