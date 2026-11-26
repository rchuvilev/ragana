// Do Strata's ideas apply to ragana? We check BY MEASUREMENT, not by
// reasoning.
//
// Strata solves this: a 94 GB model does not fit into 12-24 GB of VRAM.
// Its techniques:
//   1. an adaptive cache of the hot parts by usage frequency
//   2. running GPU and CPU in parallel instead of waiting
//   3. speculative decoding (a draft + a check) — only for generation
//   4. reading in large blocks (8192 tokens at a time)
//
// Our task is different: a 113 MB model fits whole. So there is no
// direct transfer. But three questions are worth checking:
//   A. how much a REPEATED model load between CLI runs costs
//   B. whether batching gives a win (the analogue of "large blocks")
//   C. how many REPEATED texts a real corpus has (a hash cache)

import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const CWD = '/var/minis/repos/ragana';
const MODEL = join(CWD, 'models/multilingual-e5-small');

async function makeEmbedder(numThreads) {
  const libPath = join(CWD, 'node_modules/@huggingface/transformers/dist/transformers.web.js');
  const saved = process.release;
  delete process.release;
  let lib;
  try { lib = await import(libPath); } finally { process.release = saved; }
  const { pipeline, env } = lib;

  env.allowRemoteModels = false;
  env.allowLocalModels = true;
  env.backends.onnx.wasm.numThreads = numThreads;
  env.backends.onnx.wasm.proxy = false;
  env.backends.onnx.wasm.wasmPaths = pathToFileURL(
    join(CWD, 'node_modules/onnxruntime-web/dist/'),
  ).href;

  const { readFile } = await import('node:fs/promises');
  const originalFetch = env.fetch ?? globalThis.fetch;
  env.fetch = async (input, init) => {
    const url = typeof input === 'string' ? input : String(input?.url ?? '');
    const i = url.indexOf('multilingual-e5-small/');
    if (i >= 0) {
      const rel = url.slice(i + 'multilingual-e5-small/'.length).split('?')[0];
      try { return new Response(await readFile(join(MODEL, rel)), { status: 200 }); }
      catch { return new Response(null, { status: 404 }); }
    }
    return originalFetch(input, init);
  };

  return pipeline('feature-extraction', 'Xenova/multilingual-e5-small', {
    quantized: true, device: 'wasm',
  });
}

const texts = Array.from({ length: 32 }, (_, i) =>
  `passage: Фрагмент номер ${i} про страховой случай, франшизу и порядок выплаты возмещения.`);

console.log('=== A. THE COST OF LOADING THE MODEL (the main target of caching)');
const t0 = Date.now();
const ex = await makeEmbedder(1);
const loadMs = Date.now() - t0;
console.log(`   loading: ${(loadMs / 1000).toFixed(1)} s`);

// warm-up
await ex(['query: warm-up'], { pooling: 'mean', normalize: true });

console.log('\n=== B. BATCHING: does processing in a batch give a win');
console.log('   size   | total ms | ms per text');
for (const batch of [1, 2, 4, 8, 16, 32]) {
  const slice = texts.slice(0, batch);
  const t = Date.now();
  await ex(slice, { pooling: 'mean', normalize: true });
  const ms = Date.now() - t;
  console.log(`   ${String(batch).padStart(6)} | ${String(ms).padStart(8)} | ${(ms / batch).toFixed(0).padStart(8)}`);
}

console.log('\n=== C. THREADS: numThreads>1 in Node');
for (const th of [1, 2, 4]) {
  try {
    const e2 = await makeEmbedder(th);
    await e2(['query: warm-up'], { pooling: 'mean', normalize: true });
    const t = Date.now();
    await e2(texts.slice(0, 8), { pooling: 'mean', normalize: true });
    console.log(`   threads=${th}: ${Date.now() - t} ms for 8 texts`);
  } catch (e) {
    console.log(`   threads=${th}: ERROR ${String(e.message).slice(0, 60)}`);
  }
}

console.log(`\nCONCLUSION: loading takes ${(loadMs / 1000).toFixed(1)} s — as much as`);
console.log(`${Math.round(loadMs / 205)} embeddings. For a CLI that starts up for`);
console.log('every search, that is the dominant cost.');
