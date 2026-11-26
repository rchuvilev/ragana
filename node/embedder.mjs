// The embedder on Transformers.js (multilingual-e5-small, ONNX/WASM).
//
// MEASURED 2026-11-22 on a Redmi Note 10 Pro (Snapdragon 732G, wasm, 4
// threads):
//   model loading  7.2 s
//   embedding      ~438 ms per text
//   384 dimensions, ranking correct (0.87 / 0.80 / 0.69)
//
// FOUR WORKAROUNDS, without which this does not work on
// Alpine/musl/aarch64. All of them verified; none requires patching the
// library:
//
// 1. The native onnxruntime-node DOES NOT LINK:
//      Error relocating libonnxruntime.so.1: __getauxval: symbol not found
//    That is a glibc symbol, and this is musl. The
//    node_modules/onnxruntime-node directory simply has to be removed
//    (see tools/setup-model.sh).
//
// 2. exports in package.json FORBIDS the ./dist/transformers.web.js
//    subpath. Workaround: import BY ABSOLUTE PATH — the exports map
//    does not affect file://.
//
// 3. Under Node the library ALWAYS takes the native path: the
//    IS_NODE_ENV check comes before the web branch and is computed ONCE
//    at import time from process.release.name. Workaround: hide
//    process.release temporarily BEFORE the import and restore it
//    afterwards.
//    ⚠️ A global Symbol.for('onnxruntime') is NOT suitable: it bypasses
//    the block that fills supportedDevices and yields "Unsupported
//    device: wasm".
//
// 4. The web build does not link node:fs => local models cannot be
//    read. Workaround: intercept env.fetch and return new Response(buf)
//    from a file.
//    ⚠️ Do NOT use env.useCustomCache — it returns a path string and
//    breaks with ERR_INVALID_URL in web mode.

import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { asPassage, asQuery } from '../core/fusion.mjs';

const DEFAULT_MODEL = 'Xenova/multilingual-e5-small';
const DEFAULT_DIM = 384;

/**
 * @param {string} modelDir the directory with config.json, tokenizer.json and onnx/
 * @param {object} [opts]
 * @param {string} [opts.modelId]
 * @param {boolean} [opts.quantized]
 * @returns {Promise<import('../core/engine.mjs').Embedder>}
 */
export async function createEmbedder(modelDir, opts = {}) {
  const { modelId = DEFAULT_MODEL, quantized = true } = opts;

  const transformersPath = join(
    process.cwd(),
    'node_modules/@huggingface/transformers/dist/transformers.web.js',
  );

  // Workaround 3: hide process.release before the import, restore it right after.
  const savedRelease = process.release;
  // @ts-ignore — a deliberate temporary substitution
  delete process.release;
  /** @type {any} */
  let lib;
  try {
    lib = await import(transformersPath);
  } finally {
    // @ts-ignore
    process.release = savedRelease;
  }

  const { pipeline, env } = lib;

  env.allowRemoteModels = false;
  env.allowLocalModels = true;
  // 🔴 A FIFTH obstacle (not seen before): onnxruntime-web creates its
  // worker through a blob: URL, while Node's ESM loader supports only
  // file:/data:/node: => 'no available backend found. ERR: [wasm]
  // ERR_UNSUPPORTED_ESM_URL_SCHEME ... Received protocol blob:'.
  // Single-threaded mode creates no worker at all. IN THE BROWSER this
  // is unnecessary: blob: works there and numThreads=4 gives a real
  // speed-up.
  env.backends.onnx.wasm.numThreads = 1;
  env.backends.onnx.wasm.proxy = false;
  // wasmPaths MUST be a file:// URL and not a path: Node's ESM loader
  // accepts only the file:/data:/node: schemes, and treats a bare path
  // as https:, going to a CDN (which is unavailable here).
  env.backends.onnx.wasm.wasmPaths = pathToFileURL(
    join(process.cwd(), 'node_modules/onnxruntime-web/dist/'),
  ).href;

  // Workaround 4: serve the model files from a local directory through fetch.
  const originalFetch = env.fetch ?? globalThis.fetch;
  /** @param {any} input @param {any} init */
  env.fetch = async (input, init) => {
    const url = typeof input === 'string' ? input : String(input?.url ?? '');
    const marker = `${modelId}/`;
    const idx = url.indexOf(marker);
    if (idx >= 0) {
      const rel = url.slice(idx + marker.length).split('?')[0] ?? '';
      try {
        const buf = await readFile(join(modelDir, rel));
        return new Response(buf, { status: 200 });
      } catch {
        return new Response(null, { status: 404 });
      }
    }
    return originalFetch(input, init);
  };

  const extractor = await pipeline('feature-extraction', modelId, {
    quantized,
    device: 'wasm',
  });

  /** @type {import('../core/engine.mjs').Embedder} */
  return {
    dim: DEFAULT_DIM,
    async embed(texts) {
      if (texts.length === 0) return [];
      const out = await extractor(texts, { pooling: 'mean', normalize: true });
      /** @type {Float32Array[]} */
      const vectors = [];
      const data = out.data;
      const dim = out.dims[out.dims.length - 1] ?? DEFAULT_DIM;
      for (let i = 0; i < texts.length; i++) {
        vectors.push(Float32Array.from(data.slice(i * dim, (i + 1) * dim)));
      }
      return vectors;
    },
  };
}

export { asPassage, asQuery, DEFAULT_MODEL, DEFAULT_DIM };
