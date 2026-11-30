// The single entry point for loading Transformers.js.
//
// 🔴 THIS MODULE REMOVES A THREEFOLD DUPLICATION. The very same set of
// four workarounds had been copied into asr.ts, embedder.ts and
// vision.ts — meaning a bug in it would have to be fixed in three
// places, and a divergence between the copies would only show up in
// production.
//
// FOUR WORKAROUNDS FOR ALPINE/MUSL (each one confirmed by a failure):
//
// 1. The native onnxruntime-node DOES NOT LINK:
//      Error relocating libonnxruntime.so.1: __getauxval: symbol not found
//    That is a glibc symbol, and this is musl. Hence the web build
//    instead of the node build.
//
// 2. A STATIC IMPORT of the web build IS UNUSABLE: with IS_NODE_ENV &&
//    return_path there is an EMPTY branch in loadResourceFile
//    (transformers.web.js:7578), result stays undefined, and everything
//    fails with 'Unable to get model file path or buffer' — a message
//    that points at the model while the cause is the loading method.
//
// 3. IS_NODE_ENV is computed ONCE at module initialisation from
//    process.release.name, and cannot be substituted after the import.
//    That is why process.release is hidden BEFORE the dynamic import.
//    ⚠️ A global Symbol.for('onnxruntime') is NOT suitable: it bypasses
//    the block that fills supportedDevices and yields "Unsupported
//    device: wasm".
//
// 4. numThreads=1 is mandatory: ORT creates its worker through a blob:
//    URL, which Bun and Node do not load ('no available backend found
//    ... protocol blob:'). IN THE BROWSER it is the other way round —
//    there blob: works and threads speed things up.
//
// 5. wasmPaths MUST be a file:// URL and not a path: otherwise the
//    loader treats it as https: and goes to a CDN for the wasm.

import { pathToFileURL } from 'node:url';
import { materializeOrt, materializeLib } from './assets.ts';

/** The loaded library with all the classes we need. */
export interface Transformers {
  pipeline: (task: string, model: string, opts?: unknown) => Promise<unknown>;
  env: Record<string, never> & Record<string, unknown>;
  AutoProcessor: { from_pretrained: (id: string, o?: unknown) => Promise<unknown> };
  AutoTokenizer: { from_pretrained: (id: string, o?: unknown) => Promise<unknown> };
  Florence2ForConditionalGeneration: {
    from_pretrained: (id: string, o?: unknown) => Promise<unknown>;
  };
  RawImage: new (data: Uint8ClampedArray, w: number, h: number, c: number) => unknown;
  [key: string]: unknown;
}

/** Cache: the library is loaded once per process. */
let cached: Transformers | null = null;

/**
 * Brings Transformers.js up with all the workarounds.
 *
 * Returns the same library on repeated calls: its initialisation takes
 * noticeable time, and env is a global object, so configuring it again
 * would overwrite the previous setup.
 */
export async function loadTransformers(): Promise<Transformers> {
  if (cached) return cached;

  const ortDir = await materializeOrt();
  const libPath = await materializeLib();

  // Workaround 3: hide process.release BEFORE the import
  const savedRelease = process.release;
  // @ts-expect-error a deliberate temporary substitution
  delete process.release;
  let lib: Transformers;
  try {
    lib = (await import(libPath)) as Transformers;
  } finally {
    // @ts-expect-error put it back
    process.release = savedRelease;
  }

  const env = lib.env as Record<string, any>;
  env.allowRemoteModels = false;
  env.allowLocalModels = true;
  env.localModelPath = '/models/';

  // env.backends.onnx.wasm is created LAZILY: touching it before
  // initialisation gave 'undefined is not an object'
  env.backends ??= {};
  env.backends.onnx ??= {};
  env.backends.onnx.wasm ??= {};
  env.backends.onnx.wasm.numThreads = 1;
  env.backends.onnx.wasm.proxy = false;
  env.backends.onnx.wasm.wasmPaths = pathToFileURL(ortDir + '/').href;

  // ⚠️ Do NOT enable useFS: the web build does not link node:fs, and
  // trying gives 'node_fs_default.existsSync is not a function'
  env.useFS = false;

  cached = lib;
  return lib;
}

/**
 * Intercepts model file loading and serves the ones embedded into the
 * binary.
 *
 * Called AFTER loadTransformers and BEFORE the model is created. The
 * interceptors stack: every model registers its own set of files, and a
 * request travels further down the chain when the current one does not
 * recognise it.
 *
 * @param lib the library from loadTransformers
 * @param marker the part of the URL that identifies the model
 *        ('Florence-2-base/')
 * @param files relative path -> real path to the file
 * @param aliases name substitution: different builds ask for either
 *        model.onnx or model_quantized.onnx
 */
export function serveModelFiles(
  lib: Transformers,
  marker: string,
  files: Record<string, string>,
  aliases: Record<string, string> = {},
): void {
  const env = lib.env as Record<string, any>;
  const previous = env.fetch ?? globalThis.fetch;

  env.fetch = async (input: unknown, init?: unknown): Promise<Response> => {
    const url = typeof input === 'string'
      ? input
      : String((input as { url?: string })?.url ?? '');
    const idx = url.indexOf(marker);

    if (idx >= 0) {
      let rel = url.slice(idx + marker.length).split('?')[0] ?? '';
      rel = aliases[rel] ?? rel;
      const embedded = files[rel];
      if (embedded) {
        const file = Bun.file(embedded);
        if (await file.exists()) {
          // 🔴 THE FILE IS STREAMED, NOT READ INTO AN ARRAY BUFFER. The
          // embedder's weights are 113 MB and Florence's are 265 MB, so
          // `new Response(await file.arrayBuffer())` put a copy of that
          // on the JS heap next to the one the library then makes and
          // the one ORT copies into WASM. Measured on the embedder:
          // peak RSS 1520 MB buffered against 1443 MB streamed, with a
          // byte-identical output vector.
          return new Response(file, { status: 200 });
        }
      }
      // An explicit 404 instead of silence: the library will report
      // which file is missing, and the cause is visible at once
      return new Response(null, { status: 404 });
    }

    return previous(input, init);
  };
}

/** Resets the cache — needed only by the tests. */
export function resetRuntime(): void {
  cached = null;
}
