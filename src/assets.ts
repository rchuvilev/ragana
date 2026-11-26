// Resources embedded into the executable.
//
// `import x from './file' with { type: 'file' }` makes bun build
// --compile put the file INSIDE the binary and, at run time, return a
// path in the virtual file system /$bunfs/root/.
//
// VERIFIED BY A STRICT CONTROL: the 113 MB model is read out of the
// binary even after the original .onnx has been REMOVED FROM DISK. That
// is, this is real embedding and not a reference to a neighbouring
// file.
//   empty binary           75.5 MB
//   + the e5 model (113 MB) 184.8 MB
//
// In development (bun run src/main.ts) the same imports yield ordinary
// paths to files on disk, so the code is one and the same.

import onnxModel from '../models/multilingual-e5-small/onnx/model_quantized.onnx' with { type: 'file' };
import modelConfig from '../models/multilingual-e5-small/config.json' with { type: 'file' };
import tokenizer from '../models/multilingual-e5-small/tokenizer.json' with { type: 'file' };
import tokenizerConfig from '../models/multilingual-e5-small/tokenizer_config.json' with { type: 'file' };
import specialTokens from '../models/multilingual-e5-small/special_tokens_map.json' with { type: 'file' };

// Florence-2: table recognition and image descriptions.
// 265 MB in four parts — an autoregressive model that is noticeably
// slower than tesseract, so it is used on demand (--ocr florence)
// rather than instead of it.
import flVision from '../models/florence-2-base/onnx/vision_encoder_quantized.onnx' with { type: 'file' };
import flDecoder from '../models/florence-2-base/onnx/decoder_model_merged_quantized.onnx' with { type: 'file' };
import flEncoder from '../models/florence-2-base/onnx/encoder_model_quantized.onnx' with { type: 'file' };
import flEmbed from '../models/florence-2-base/onnx/embed_tokens_quantized.onnx' with { type: 'file' };
import flConfig from '../models/florence-2-base/config.json' with { type: 'file' };
import flGenConfig from '../models/florence-2-base/generation_config.json' with { type: 'file' };
import flPreproc from '../models/florence-2-base/preprocessor_config.json' with { type: 'file' };
import flTokenizer from '../models/florence-2-base/tokenizer.json' with { type: 'file' };
import flTokenizerCfg from '../models/florence-2-base/tokenizer_config.json' with { type: 'file' };

// The ONNX WASM runtime. Embedded as a FILE, because onnxruntime-web
// loads it by path at run time rather than by import — a static import
// would not pull it in.
// 🔴 The .jsep. variant is the one needed: ort.bundle.min.mjs, which
// Transformers.js pulls in, looks for ort-wasm-simd-threaded.jsep.wasm.
// The plain ort-wasm-simd-threaded.wasm was laid out next to it, but
// ORT never looked for it — and the crash read as 'Unable to get model
// file path or buffer', i.e. pointed at the model instead of the
// runtime.
import ortJsepWasm from '../node_modules/onnxruntime-web/dist/ort-wasm-simd-threaded.jsep.wasm' with { type: 'file' };
import ortJsepMjs from '../node_modules/onnxruntime-web/dist/ort-wasm-simd-threaded.jsep.mjs' with { type: 'file' };
import ortAsyncWasm from '../node_modules/onnxruntime-web/dist/ort-wasm-simd-threaded.asyncify.wasm' with { type: 'file' };
import ortAsyncMjs from '../node_modules/onnxruntime-web/dist/ort-wasm-simd-threaded.asyncify.mjs' with { type: 'file' };

/**
 * Files of the embedding model.
 *
 * The key is the path Transformers.js will request them by, relative to
 * the model directory. The value is the real path (inside the binary
 * that is /$bunfs/..., in development an ordinary file).
 */
export const EMBEDDER_FILES: Record<string, string> = {
  'onnx/model_quantized.onnx': onnxModel,
  'config.json': modelConfig,
  'tokenizer.json': tokenizer,
  'tokenizer_config.json': tokenizerConfig,
  'special_tokens_map.json': specialTokens,
};

// The JS libraries as FILES: a static import of the web build breaks
// (the empty IS_NODE_ENV && return_path branch), so it is loaded
// dynamically — but the file itself is embedded and laid out next to
// ORT so the binary does not depend on node_modules on disk.
import libTransformers from '../node_modules/@huggingface/transformers/dist/transformers.web.js' with { type: 'file' };
import libOrt from '../node_modules/onnxruntime-web/dist/ort.bundle.min.mjs' with { type: 'file' };
import libOrtWebgpu from '../node_modules/onnxruntime-web/dist/ort.webgpu.bundle.min.mjs' with { type: 'file' };
// onnxruntime-common consists of 21 modules with relative imports, so
// it is pre-bundled into ONE file (tools/vendor.sh): copying 21 files
// and fixing the paths inside each is brittle.
import libOrtCommon from '../vendor/ort-common.mjs' with { type: 'file' };

/** Florence-2 files — the keys match the requested paths. */
export const FLORENCE_FILES: Record<string, string> = {
  'onnx/vision_encoder_quantized.onnx': flVision,
  'onnx/decoder_model_merged_quantized.onnx': flDecoder,
  'onnx/encoder_model_quantized.onnx': flEncoder,
  'onnx/embed_tokens_quantized.onnx': flEmbed,
  'config.json': flConfig,
  'generation_config.json': flGenConfig,
  'preprocessor_config.json': flPreproc,
  'tokenizer.json': flTokenizer,
  'tokenizer_config.json': flTokenizerCfg,
};

/**
 * Files of the ONNX runtime.
 *
 * ORT looks for them in the wasmPaths directory BY NAME, so at startup
 * they have to be laid out into a temporary directory: the virtual
 * /$bunfs/ file system gives paths with hashes in the names, and ORT
 * will not find them that way.
 */
export const ORT_FILES: Record<string, string> = {
  // Which variant ORT demands depends on which of its builds ends up
  // loaded (ort.bundle vs ort.webgpu.bundle), and that is the library's
  // own decision. We lay out both: an extra 40 MB in the binary is
  // cheaper than a 'no available backend found' crash on someone
  // else's machine.
  'ort-wasm-simd-threaded.jsep.wasm': ortJsepWasm,
  'ort-wasm-simd-threaded.jsep.mjs': ortJsepMjs,
  'ort-wasm-simd-threaded.asyncify.wasm': ortAsyncWasm,
  'ort-wasm-simd-threaded.asyncify.mjs': ortAsyncMjs,
};

/**
 * Lays the ONNX runtime out into a temporary directory and returns its
 * path.
 *
 * Idempotent: when the files are already there and match in size, the
 * rewrite is skipped — copying 13.6 MB on every CLI start would be a
 * noticeable delay.
 */
export async function materializeOrt(): Promise<string> {
  const { tmpdir } = await import('node:os');
  const { mkdir } = await import('node:fs/promises');
  const { join } = await import('node:path');

  const dir = join(tmpdir(), 'ragana-ort');
  await mkdir(dir, { recursive: true });

  for (const [name, src] of Object.entries(ORT_FILES)) {
    const dest = join(dir, name);
    const srcFile = Bun.file(src);
    const destFile = Bun.file(dest);
    if (await destFile.exists() && destFile.size === srcFile.size) continue;
    await Bun.write(dest, srcFile);
  }
  return dir;
}

/**
 * Lays the libraries out so that a dynamic import finds them without
 * node_modules on disk.
 *
 * The layout mirrors the node_modules structure, because
 * transformers.web.js imports 'onnxruntime-web' BY PACKAGE NAME, and
 * the resolver looks for it in the nearest node_modules up the tree.
 * Returns the path to transformers.web.js itself.
 */
export async function materializeLib(): Promise<string> {
  const { tmpdir } = await import('node:os');
  const { mkdir } = await import('node:fs/promises');
  const { join } = await import('node:path');

  const base = join(tmpdir(), 'ragana-lib');
  const hfDist = join(base, 'hf');
  const ortDist = join(base, 'ort');
  const commonDir = join(base, 'common');
  await mkdir(hfDist, { recursive: true });
  await mkdir(ortDist, { recursive: true });
  await mkdir(commonDir, { recursive: true });

  const commonPath = join(commonDir, 'index.js');
  const copies: Array<[string, string]> = [
    [join(hfDist, 'transformers.web.js'), libTransformers],
    [join(ortDist, 'ort.bundle.min.mjs'), libOrt],
    [join(ortDist, 'ort.webgpu.bundle.min.mjs'), libOrtWebgpu],
    [commonPath, libOrtCommon],
    ...Object.entries(ORT_FILES).map(
      ([name, src]) => [join(ortDist, name), src] as [string, string],
    ),
  ];
  for (const [dest, src] of copies) {
    const srcFile = Bun.file(src);
    const destFile = Bun.file(dest);
    if (await destFile.exists() && destFile.size === srcFile.size) continue;
    await Bun.write(dest, srcFile);
  }

  // 🔴 Bun's resolver DOES NOT find packages by name in a temporary
  // directory, even with a correct node_modules layout complete with
  // manifests. So name imports are rewritten to ABSOLUTE PATHS — the
  // only thing that works regardless of where the files sit.
  //
  // Order matters: ORT is fixed first (it pulls in onnxruntime-common),
  // and only then transformers, which has to point at the ALREADY FIXED
  // ORT files rather than the original ones.
  const patch = async (src: string, dst: string, map: Array<[string, string]>) => {
    if (await Bun.file(dst).exists()) return;
    let code = await Bun.file(src).text();
    for (const [name, path] of map) {
      code = code
        .replaceAll(`"${name}"`, JSON.stringify(path))
        .replaceAll(`'${name}'`, JSON.stringify(path));
    }
    await Bun.write(dst, code);
  };

  const ortFixed = join(ortDist, 'ort.fixed.mjs');
  const webgpuFixed = join(ortDist, 'ort.webgpu.fixed.mjs');
  await patch(join(ortDist, 'ort.bundle.min.mjs'), ortFixed,
    [['onnxruntime-common', commonPath]]);
  await patch(join(ortDist, 'ort.webgpu.bundle.min.mjs'), webgpuFixed,
    [['onnxruntime-common', commonPath]]);

  // transformers imports onnxruntime-common DIRECTLY, in addition to
  // ORT — verified by grepping the build. Without this line the binary
  // crashed with 'Cannot find package onnxruntime-common' only after
  // node_modules had been removed from disk: while the directory was
  // there the resolver found the package and the defect was invisible.
  const hfFixed = join(hfDist, 'transformers.fixed.mjs');
  await patch(join(hfDist, 'transformers.web.js'), hfFixed, [
    ['onnxruntime-web/webgpu', webgpuFixed],
    ['onnxruntime-web', ortFixed],
    ['onnxruntime-common', commonPath],
  ]);

  return hfFixed;
}

/** Whether we are running from inside a compiled binary. */
export function isCompiled(): boolean {
  return EMBEDDER_FILES['config.json']!.startsWith('/$bunfs/');
}

/**
 * Returns the contents of a model file by its relative path.
 * Returns null when there is no such file — the caller has to handle
 * that instead of receiving an empty buffer and guessing.
 */
export async function readEmbedderFile(rel: string): Promise<Uint8Array | null> {
  const path = EMBEDDER_FILES[rel];
  if (!path) return null;
  const file = Bun.file(path);
  if (!(await file.exists())) return null;
  return new Uint8Array(await file.arrayBuffer());
}

/** A summary for diagnostics: what is embedded and how much it weighs. */
export async function assetReport(): Promise<Array<{ name: string; bytes: number }>> {
  const out: Array<{ name: string; bytes: number }> = [];
  for (const [name, path] of Object.entries(EMBEDDER_FILES)) {
    const f = Bun.file(path);
    out.push({ name, bytes: (await f.exists()) ? f.size : 0 });
  }
  return out;
}
