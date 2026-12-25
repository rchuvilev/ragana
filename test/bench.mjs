// The measurement that justifies rejecting HNSW. The claim to check:
// a brute-force scan is negligible next to the ~438 ms of embedding the
// query.
import { VectorStore, DIM } from '../src/core/vector.mjs';

const EMBED_MS = 438; // measured 2026-11-22, multilingual-e5-small on this phone

/** @param {number} seed */
const rnd = (seed) => {
  let s = seed;
  return () => ((s = (s * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff) * 2 - 1;
};

console.log(`${DIM} dimensions, embedding a query = ${EMBED_MS} ms (measured)\n`);
console.log('chunks |  RAM   | search k=5 | share of a query');
console.log('-------|--------|-----------|----------------');

for (const n of [1000, 5000, 20000, 50000]) {
  const vs = new VectorStore(DIM, n);
  const r = rnd(42);
  const tmp = new Float32Array(DIM);
  for (let i = 0; i < n; i++) {
    for (let d = 0; d < DIM; d++) tmp[d] = r();
    vs.add(`c${i}`, tmp);
  }
  const q = Float32Array.from({ length: DIM }, r);

  for (let i = 0; i < 5; i++) vs.search(q, 5); // warming the JIT up

  const runs = 20;
  const t0 = performance.now();
  for (let i = 0; i < runs; i++) vs.search(q, 5);
  const ms = (performance.now() - t0) / runs;

  const mb = (n * DIM * 4) / 1048576;
  const pct = (ms / (EMBED_MS + ms)) * 100;
  console.log(
    `${String(n).padStart(6)} | ${mb.toFixed(1).padStart(5)}M | ` +
    `${ms.toFixed(2).padStart(7)} ms | ${pct.toFixed(2).padStart(6)}%`,
  );
}

console.log('\nConclusion: while the share stays well under 50%, an index optimises the wrong thing.');
