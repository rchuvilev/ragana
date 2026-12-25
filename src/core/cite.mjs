// Citation linking and the reference validator.
//
// THE PRINCIPLE that shapes the whole construction:
//   extractive (selection / ordering / grouping)  !=
//   abstractive (producing new text)
// For insurance, medicine and law only the first mode is admissible:
// the answer's text is QUOTED verbatim, while the model (if there is
// one at all) returns JSON with references to chunks — it may invent
// headings, but not text. Then a hallucination in the facts is
// structurally impossible: there is nothing to invent.
//
// The validator checks that every reference points at an existing chunk
// and that the citation's interval lies within its bounds. An invalid
// structure means degrading to the raw results, not showing something
// made up.

/** @typedef {import('./types.js').Chunk} Chunk */
/** @typedef {import('./types.js').Citation} Citation */

/**
 * How a hit was found, in words — and the ONLY copy of those words.
 *
 * 🔴 THE SCORE ALONE IS NOT INTERPRETABLE. It comes from RRF fusion,
 * where a top hit is ~0.02; next to the 0.811 cosine threshold that
 * reads as "almost certainly wrong", which is false. What separates a
 * strong match from a weak one is WHICH arm found it, so this label
 * carries more than the number beside it — and a word-only hit on a
 * question is the case to discount.
 *
 * It lives in the core because both the block a model reads
 * (src/cli/context.ts) and the badge a person reads
 * (src/tui/.../atomViaBadge) need it. They had a copy each: two names
 * for the same hit are two claims about it.
 *
 * @type {Record<string, string>}
 */
export const VIA_LABEL = {
  hybrid: 'meaning+words',
  vector: 'meaning',
  lexical: 'words only',
};

/**
 * Attaches chunk texts to the search results.
 *
 * 🔴 `kinds` says which arm produced each fused list, and it is not
 * optional information: a caller may run one search per sub-query and
 * may skip an arm entirely (--mode vector). Deducing it from the
 * position labelled a pure vector search "words only", and in a split
 * question it called an excerpt both arms agreed on "vector" — which
 * the agreement rule then drops from an agent's prompt. The default
 * describes the plain two-list case, which is all core/engine.mjs has.
 *
 * @param {Array<{id: string, score: number, ranks?: number[]}>} ranked
 * @param {Map<string, Chunk>} byId
 * @param {object} [opts]
 * @param {number} [opts.limit]
 * @param {Array<'lexical' | 'vector'>} [opts.kinds]
 * @returns {Citation[]}
 */
export function link(ranked, byId, { limit = 5, kinds = ['lexical', 'vector'] } = {}) {
  /** @type {Citation[]} */
  const out = [];
  for (const r of ranked) {
    const chunk = byId.get(r.id);
    if (!chunk) continue; // the chunk is gone — skipped silently, see dropped()
    /** @type {Citation['via']} */
    let via = 'vector';
    if (r.ranks) {
      let inLex = false;
      let inVec = false;
      r.ranks.forEach((rank, i) => {
        if (rank <= 0) return;
        if (kinds[i] === 'vector') inVec = true;
        else inLex = true;
      });
      via = inLex && inVec ? 'hybrid' : inLex ? 'lexical' : 'vector';
    }
    out.push({ chunk, score: r.score, via });
    if (out.length >= limit) break;
  }
  return out;
}

/**
 * References that point at chunks which do not exist.
 *
 * A separate function rather than a silent skip inside link(): such
 * references mean the index has drifted from the storage, and that has
 * to be seen, not hidden.
 *
 * @param {Array<{id: string}>} ranked
 * @param {Map<string, Chunk>} byId
 * @returns {string[]}
 */
export function dropped(ranked, byId) {
  return ranked.filter((r) => !byId.has(r.id)).map((r) => r.id);
}

/**
 * Collapses neighbouring chunks of one file into a continuous fragment.
 *
 * The overlap in chunking means two neighbouring hits share some text,
 * and showing it twice is noise. The merge goes BY COORDINATES, so the
 * result stays a verbatim slice of the source.
 *
 * @param {Citation[]} cites
 * @returns {Citation[]}
 */
export function mergeAdjacent(cites) {
  /** @type {Map<string, Citation[]>} */
  const byPath = new Map();
  for (const c of cites) {
    const list = byPath.get(c.chunk.path);
    if (list) list.push(c);
    else byPath.set(c.chunk.path, [c]);
  }

  /** @type {Citation[]} */
  const out = [];
  for (const list of byPath.values()) {
    list.sort((a, b) => a.chunk.start - b.chunk.start);
    /** @type {Citation[]} */
    const merged = [];
    for (const c of list) {
      const prev = merged.length > 0 ? merged[merged.length - 1] : undefined;
      if (prev && c.chunk.start <= prev.chunk.end) {
        // they overlap or touch — widen the interval.
        // text is cleared: after the merge it is restored from the
        // source through rehydrate(), so the citation stays a VERBATIM
        // slice.
        merged[merged.length - 1] = {
          chunk: {
            ...prev.chunk,
            start: Math.min(prev.chunk.start, c.chunk.start),
            end: Math.max(prev.chunk.end, c.chunk.end),
            text: '',
          },
          score: Math.max(prev.score, c.score),
          // 🔴 A MERGE MAY NOT INVENT AGREEMENT. Two neighbouring
          // chunks, one found only by words and one only by meaning,
          // used to come out of here labelled `hybrid` — and that
          // label is not a description, it is what `--context` and
          // the hook treat as PROOF both arms ranked the passage.
          // They had not: they had ranked two different passages that
          // happen to touch. Measured on 25 513 chunks, merging
          // raised the hybrid count on 2 of 8 queries, one of them
          // the junk prompt "запусти тесты" (1 -> 2), which is the
          // hook attaching a document nothing agreed on.
          // So agreement survives a merge, it is never created by
          // one: the better-scored part's label wins otherwise.
          via: prev.via === c.via ? prev.via
            : prev.via === 'hybrid' || c.via === 'hybrid' ? 'hybrid'
              : prev.score >= c.score ? prev.via : c.via,
        };
      } else {
        merged.push({ ...c });
      }
    }
    out.push(...merged);
  }
  return out.sort((a, b) => b.score - a.score);
}

/**
 * Restores the text of merged citations from the source.
 * Called AFTER mergeAdjacent, which clears text.
 *
 * @param {Citation[]} cites
 * @param {(path: string) => string | undefined} getSource
 * @returns {Citation[]}
 */
export function rehydrate(cites, getSource) {
  return cites.map((c) => {
    if (c.chunk.text !== '') return c;
    const src = getSource(c.chunk.path);
    if (src === undefined) return c;
    return { ...c, chunk: { ...c.chunk, text: src.slice(c.chunk.start, c.chunk.end) } };
  });
}

/**
 * @typedef {object} StructureRef
 * @property {string} chunkId
 * @property {number} [start] offset INSIDE the chunk's text
 * @property {number} [end]
 */

/**
 * @typedef {object} StructureSection
 * @property {string} heading produced by the model — this is ALLOWED
 * @property {StructureRef[]} refs the text is taken from here verbatim
 */

/**
 * Validates the answer structure that came from the model.
 *
 * Returns a list of violations. An empty list means the structure may
 * be shown; a non-empty one means degrading to the raw results. Under
 * no circumstances may a partially valid structure be shown: a missing
 * reference changes the meaning of the rest.
 *
 * @param {unknown} data
 * @param {Map<string, Chunk>} byId
 * @returns {string[]}
 */
export function validateStructure(data, byId) {
  /** @type {string[]} */
  const errs = [];

  if (data === null || typeof data !== 'object') {
    return ['the structure is not an object'];
  }
  const sections = /** @type {{sections?: unknown}} */ (data).sections;
  if (!Array.isArray(sections)) {
    return ['the sections array is missing'];
  }
  if (sections.length === 0) {
    return ['sections is empty'];
  }

  sections.forEach((sec, si) => {
    if (sec === null || typeof sec !== 'object') {
      errs.push(`sections[${si}]: not an object`);
      return;
    }
    const s = /** @type {{heading?: unknown, refs?: unknown}} */ (sec);
    if (typeof s.heading !== 'string' || s.heading.trim() === '') {
      errs.push(`sections[${si}]: empty heading`);
    }
    if (!Array.isArray(s.refs) || s.refs.length === 0) {
      errs.push(`sections[${si}]: no refs`);
      return;
    }
    s.refs.forEach((ref, ri) => {
      const where = `sections[${si}].refs[${ri}]`;
      if (ref === null || typeof ref !== 'object') {
        errs.push(`${where}: not an object`);
        return;
      }
      const r = /** @type {StructureRef} */ (ref);
      if (typeof r.chunkId !== 'string') {
        errs.push(`${where}: chunkId is not a string`);
        return;
      }
      const chunk = byId.get(r.chunkId);
      if (!chunk) {
        // The most important case: the model referenced a chunk that does not exist
        errs.push(`${where}: chunk ${r.chunkId} does not exist`);
        return;
      }
      const len = chunk.text.length;
      const start = r.start ?? 0;
      const end = r.end ?? len;
      if (!Number.isInteger(start) || !Number.isInteger(end)) {
        errs.push(`${where}: non-integer bounds`);
        return;
      }
      if (start < 0 || end > len || start >= end) {
        errs.push(`${where}: interval [${start},${end}) outside a chunk of length ${len}`);
      }
    });
  });

  return errs;
}

/**
 * Assembles the text from a validated structure. Text is ONLY sliced,
 * never produced — headings come from the model, content from the
 * chunks.
 *
 * @param {{sections: StructureSection[]}} structure
 * @param {Map<string, Chunk>} byId
 * @returns {Array<{heading: string, quotes: Array<{text: string, path: string, page?: number}>}>}
 */
export function renderStructure(structure, byId) {
  return structure.sections.map((sec) => ({
    heading: sec.heading,
    quotes: sec.refs.flatMap((r) => {
      const chunk = byId.get(r.chunkId);
      if (!chunk) return [];
      const text = chunk.text.slice(r.start ?? 0, r.end ?? chunk.text.length);
      /** @type {{text: string, path: string, page?: number}} */
      const q = { text, path: chunk.path };
      if (chunk.page !== undefined) q.page = chunk.page;
      return [q];
    }),
  }));
}

/**
 * A human-readable reference to the source.
 * @param {Chunk} chunk
 * @returns {string}
 */
export function sourceLabel(chunk) {
  const name = chunk.path.slice(chunk.path.lastIndexOf('/') + 1) || chunk.path;
  return chunk.page !== undefined ? `${name}, p. ${chunk.page}` : name;
}
