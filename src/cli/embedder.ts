// The multilingual-e5-small embedder on top of the files embedded into
// the binary.
//
// Every Alpine/musl workaround lives in src/runtime.ts, together with
// the reason for each. Only what is specific to this model stays here.
//
// MEASURED: loading 5.7-7.7 s, embedding 205 ms per text, a batch of 24
// gives 139 ms per text (a 1.75x speed-up over one-by-one processing).

import { EMBEDDER_FILES } from './assets.ts';
import { loadTransformers, serveModelFiles } from './runtime.ts';
import type { Embedder } from './types.ts';

const MODEL_ID = 'Xenova/multilingual-e5-small';
const DIM = 384;

export async function createEmbedder(): Promise<Embedder> {
  // Loading the library and all the musl workarounds live in
  // src/runtime.ts, the single point for the embedder, ASR and
  // Florence-2. This code used to be copied into three files.
  const lib = await loadTransformers();
  serveModelFiles(lib, 'multilingual-e5-small/', EMBEDDER_FILES, {
    // Different builds ask for model.onnx or for the quantized variant
    'onnx/model.onnx': 'onnx/model_quantized.onnx',
  });

  const extractor = await (lib.pipeline as any)(
    'feature-extraction', MODEL_ID, { quantized: true, device: 'wasm' },
  );

  return {
    dim: DIM,
    async embed(texts: string[]): Promise<Float32Array[]> {
      if (texts.length === 0) return [];
      const out = await extractor(texts, { pooling: 'mean', normalize: true });
      const dim = out.dims[out.dims.length - 1] ?? DIM;
      const vectors: Float32Array[] = [];
      for (let i = 0; i < texts.length; i++) {
        vectors.push(Float32Array.from(out.data.slice(i * dim, (i + 1) * dim)));
      }
      return vectors;
    },
  };
}

/**
 * The embedder every command actually uses: the model behind the
 * cache.
 *
 * 🔴 IT LIVES HERE SO THERE IS ONE OF IT. `main.ts` had it private,
 * and `tools/eval.ts` — which exists to measure what ships — would
 * have had to build its own. A measurement of a pipeline assembled
 * slightly differently from the shipping one is the mistake that
 * deleted the last eval harness (see CLAUDE.md on `test/eval.mjs`).
 *
 * Loading the model costs 6-7.7 s — about thirty embeddings, i.e. the
 * dominant expense for a one-shot CLI. The cache (measured: 136x on a
 * repeat) removes it for texts already seen.
 */
export async function createCachedEmbedder(dbFile: string): Promise<Embedder> {
  const raw = await createEmbedder();
  const { EmbeddingCache, withCache } = await import('./cache.ts');
  const cache = new EmbeddingCache(dbFile, 'multilingual-e5-small', raw.dim);
  return withCache(raw, cache);
}
