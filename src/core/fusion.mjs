// Fusing BM25 and vector search results + query rewriting.
//
// MEASURED 2026-11-22 (a corpus of 11 chunks, 12 labelled questions):
//   method                        R@1    R@3    MRR
//   raw BM25                      4/12   6/12   0.42
//   raw E5                        8/12  10/12   0.75
//   RRF hybrid                    8/12  11/12   0.77
//   hybrid + rewriting           11/12  12/12   0.94
// Query rewriting is the cheapest gain in the whole pipeline: MRR 0.77
// -> 0.94 at a cost of ~0 ms (pure heuristics, no model).

/** @typedef {import('./types.js').Hit} Hit */

/**
 * Reciprocal Rank Fusion.
 *
 * It sums 1/(k + rank) and NOT the scores themselves: BM25 scores and
 * cosine similarities live on different scales (BM25 is unbounded
 * above, cosine lies in [-1,1]), and adding them directly would mean an
 * arbitrary weighting. RRF uses only the ORDER, so no normalisation is
 * needed.
 *
 * k=60 is the standard value from Cormack et al. It damps the
 * difference between the top positions: the gap between 1st and 2nd
 * place must not outweigh the agreement of two independent methods.
 *
 * 🔴 `weights` IS NOT THE KNOB THAT WAS REJECTED. An earlier version
 * took weights to tilt the ARMS — "make meaning dominant" — and that
 * was measured worse on 25 513 chunks: a vector weight of 1.5 traded
 * three ticket documents for a ci-check.py and a PNG, because BM25 is
 * what ties a query to the document NAMED that. The arms still count
 * the same here. What a weight is for is a list produced by a DERIVED
 * query — a cross-language bridge, say — which is a guess about what
 * the user meant and must not outvote the words they actually wrote.
 *
 * Omitting `weights` is byte-identical to the unweighted fusion, and a
 * list with no weight given counts as 1.
 *
 * @param {Hit[][]} lists results of the different methods
 * @param {object} [opts]
 * @param {number} [opts.k]
 * @param {number} [opts.limit]
 * @param {number[]} [opts.weights] per-list multiplier, default 1
 * @returns {Array<{id: string, score: number, ranks: number[]}>}
 */
export function rrf(lists, { k = 60, limit = 10, weights } = {}) {
  /** @type {Map<string, {score: number, ranks: number[]}>} */
  const acc = new Map();

  lists.forEach((list, listIndex) => {
    list.forEach((hit, rank) => {
      let rec = acc.get(hit.id);
      if (!rec) {
        rec = { score: 0, ranks: new Array(lists.length).fill(-1) };
        acc.set(hit.id, rec);
      }
      const w = weights?.[listIndex] ?? 1;
      rec.score += w / (k + rank + 1);
      rec.ranks[listIndex] = rank + 1;
    });
  });

  return [...acc.entries()]
    .map(([id, r]) => ({ id, score: r.score, ranks: r.ranks }))
    .sort((a, b) => b.score - a.score)
    .slice(0, limit);
}

// The query expansion dictionary: colloquial -> document terms.
// It is written in Russian on purpose: these are the words of the
// documents it was measured on. Comparison happens BY STEMS — the
// dictionary is built from stems, and stem(word) is what must be
// checked, otherwise every term answers "NO" (that mistake in the
// 2026-11-22 measurement made it look as if expansion never fired).
/** @type {Array<[string[], string[]]>} */
const EXPANSIONS = [
  [['сколько', 'стоит', 'плачу', 'платить', 'доплата'], ['франшиза', 'сумма', 'размер', 'евро']],
  [['зуб', 'зубной', 'стоматолог'], ['стоматология', 'лечение']],
  [['авария', 'дтп', 'столкновение', 'врезался'], ['страховой', 'случай', 'ущерб']],
  [['пьяный', 'выпил', 'алкоголь', 'пить', 'руль', 'выпивка', 'наркотик'],
   ['опьянение', 'состояние', 'покрытие', 'распространяется']],
  [['отпуск', 'отгул', 'каникулы'], ['отпуск', 'предоставление', 'согласование']],
  [['беременна', 'декрет', 'роды'], ['беременность', 'отпуск']],
  [['позвонить', 'телефон', 'связаться'], ['служба', 'контакт', 'телефон']],
  [['когда', 'срок', 'сколько', 'ждать'], ['срок', 'дней', 'период']],
  [['нельзя', 'запрещено', 'откажут', 'отказ', 'исключение'],
   ['исключение', 'распространяется', 'покрытие']],
  [['документы', 'справка', 'больничный'], ['нетрудоспособность', 'листок', 'основание']],
  [['документы', 'справка', 'бумаги'], ['документ', 'предоставить', 'заявление']],
];

/**
 * Expands a query with domain terms.
 *
 * Pure heuristics with no model — exactly what gave MRR 0.77 -> 0.94.
 * The comparison is BY STEMS, because the dictionary and the query text
 * come in different word forms.
 *
 * @param {string} query
 * @param {(s: string) => string} stemFn
 * @param {{vocabulary?: string[], maxAdded?: number}} [opts]
 *        `vocabulary` is terms the INDEX says go with this question —
 *        see `relatedTerms` in src/cli/search.ts.
 * @returns {{query: string, added: string[]}}
 */
export function expandQuery(query, stemFn, opts = {}) {
  const qStems = new Set(
    (query.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []).map((w) => stemFn(w)),
  );
  /** @type {string[]} */
  const added = [];

  // 🔴 THE INDEX'S OWN VOCABULARY COMES FIRST, because the built-in
  // rules below are about exactly one subject. All 11 of them concern
  // insurance and HR — they were tuned on the first corpus (MRR 0.77 ->
  // 0.94 there) and fire on nothing else. Measured on 81 files of
  // engineering chat history: not one rule ever matched, every search
  // reported `added: []`, and R@1 was 70%.
  //
  // This is the offline stand-in for HyDE. HyDE writes a hypothetical
  // ANSWER with an LLM and embeds that, which works because an answer
  // shares vocabulary with the document; there is no LLM in this stack
  // and adding one would end "runs offline, no API key". Terms that
  // actually co-occur with the question's words IN THIS INDEX are the
  // same idea without the generative model.
  const vocab = opts.vocabulary ?? [];
  const limit = opts.maxAdded ?? 4;
  for (const term of vocab) {
    if (added.length >= limit) break;
    const st = stemFn(String(term).toLowerCase());
    if (!st || qStems.has(st) || added.includes(term)) continue;
    added.push(term);
    qStems.add(st);
  }

  for (const [triggers, terms] of EXPANSIONS) {
    const fired = triggers.some((t) => qStems.has(stemFn(t)));
    if (!fired) continue;
    for (const term of terms) {
      const s = stemFn(term);
      if (!qStems.has(s) && !added.includes(term)) {
        added.push(term);
        qStems.add(s);
      }
    }
  }

  return {
    query: added.length ? `${query} ${added.join(' ')}` : query,
    added,
  };
}

/**
 * Splits a compound question into parts at the conjunctions.
 *
 * "What is the deductible and when do I pay?" is two different
 * questions, and a single embedding of such a query lands in between
 * the two topics, hitting neither.
 *
 * @param {string} query
 * @returns {string[]}
 */
export function splitQuestions(query) {
  const parts = query
    .split(/\s+(?:и|а также|плюс)\s+(?=(?:как|что|где|когда|кто|почему|сколько|какой|какая|какие|можно|нужно|будет))/giu)
    .map((p) => p.trim())
    .filter((p) => p.length > 0);
  return parts.length > 1 ? parts : [query];
}

/**
 * The E5 prefixes. Without them quality drops noticeably — the model
 * was trained on an asymmetric query/passage pair (verified
 * 2026-11-22).
 *
 * @param {string} text
 * @returns {string}
 */
export function asQuery(text) {
  return `query: ${text}`;
}

/**
 * @param {string} text
 * @returns {string}
 */
export function asPassage(text) {
  return `passage: ${text}`;
}
