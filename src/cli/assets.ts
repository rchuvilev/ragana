// Where the model and the WASM runtime live on disk: under `~/.ragana`,
// named at run time. ORT and Transformers.js load by path, so a path is
// all any of this has to produce.
//
// 🔴 THEY USED TO BE STATIC `import … with { type: 'file' }`, AND THE
// NPX CACHE IS WHY THEY ARE NOT. Such an import is resolved relative to
// THIS FILE when the module loads, and the specifier has to be a
// literal — so the 520 MB had to sit inside our own package, at
// `temp/models/`. npx keys its cache on the package SPECIFIER: `ragana`
// and `ragana@1.0.2` are different directories, and every upgrade
// fetched the models again. `$HOME` cannot be written as a literal
// specifier, so the imports had to go.
//
// What they bought, and what replaces it:
//  · the path — `join(storeDir(), …)`, which is what src/cli/asr.ts has
//    always done for whisper: its size is chosen at run time, so there
//    was never anything for a static import to name there;
//  · a crash at load when a file is missing — `missingAssets` in
//    src/cli/setup.ts, which names the environment instead of a module;
//  · embedding into a compiled binary — nothing builds one (no
//    `bun build --compile` in any script), and `git log` has the exact
//    form these lines had if one ever comes back.
//
// What has NOT changed: nothing here reaches into node_modules. These
// used to point at `../node_modules/onnxruntime-web/...`, and npm
// hoists — installed from the registry the dependency sits next to us
// rather than under us, so tools/link-deps.mjs had to symlink it back
// on postinstall. Everything is in vendor/ now (tools/vendor.sh).

import { join } from 'node:path';
import { storeDir } from './projects.ts';

/** A file of a model, under the machine's one store. */
const model = (path: string): string => join(storeDir(), 'models', path);
/** A vendored library or WASM build — tools/vendor.sh puts them there. */
const vendor = (name: string): string => join(storeDir(), 'vendor', name);

/**
 * Files of the embedding model.
 *
 * The key is the path Transformers.js will request them by, relative to
 * the model directory; the value is the real path on disk.
 */
export const EMBEDDER_FILES: Record<string, string> = {
  'onnx/model_quantized.onnx': model('multilingual-e5-small/onnx/model_quantized.onnx'),
  'config.json': model('multilingual-e5-small/config.json'),
  'tokenizer.json': model('multilingual-e5-small/tokenizer.json'),
  'tokenizer_config.json': model('multilingual-e5-small/tokenizer_config.json'),
  'special_tokens_map.json': model('multilingual-e5-small/special_tokens_map.json'),
};

/**
 * Florence-2: table recognition and image descriptions. 275 MB in four
 * parts — an autoregressive model noticeably slower than tesseract,
 * which is why it is used on demand rather than instead of it.
 *
 * It used to live in a module of its own (`assets-florence.ts`) for one
 * reason: a static import is resolved when the MODULE loads, so these
 * nine lines made 275 MB of weights a precondition for every run,
 * including a plain search that never touches an image. With the paths
 * built at run time there is nothing to resolve and nothing to keep
 * apart; `src/cli/vision.ts` is still the only reader.
 */
export const FLORENCE_FILES: Record<string, string> = {
  'onnx/vision_encoder_quantized.onnx': model('florence-2-base/onnx/vision_encoder_quantized.onnx'),
  'onnx/decoder_model_merged_quantized.onnx': model('florence-2-base/onnx/decoder_model_merged_quantized.onnx'),
  'onnx/encoder_model_quantized.onnx': model('florence-2-base/onnx/encoder_model_quantized.onnx'),
  'onnx/embed_tokens_quantized.onnx': model('florence-2-base/onnx/embed_tokens_quantized.onnx'),
  'config.json': model('florence-2-base/config.json'),
  'generation_config.json': model('florence-2-base/generation_config.json'),
  'preprocessor_config.json': model('florence-2-base/preprocessor_config.json'),
  'tokenizer.json': model('florence-2-base/tokenizer.json'),
  'tokenizer_config.json': model('florence-2-base/tokenizer_config.json'),
};

// The JS libraries as FILES: a static import of the web build breaks
// (the empty IS_NODE_ENV && return_path branch), so it is loaded
// dynamically from a copy laid out next to ORT in a temporary
// directory — see materializeLib for why that copy has to exist.
const libTransformers = vendor('transformers.web.js');
const libOrt = vendor('ort.bundle.min.mjs');
const libOrtWebgpu = vendor('ort.webgpu.bundle.min.mjs');
// onnxruntime-common is 85 files of ES modules with relative imports,
// so it is pre-bundled into ONE file (tools/vendor.sh): copying them
// and fixing the paths inside each is brittle.
const libOrtCommon = vendor('ort-common.mjs');

/**
 * Files of the ONNX runtime.
 *
 * ORT looks for them in the wasmPaths directory BY NAME, so at startup
 * they are laid out into a temporary directory under the names it
 * expects.
 *
 * 🔴 The .jsep. variant is the one needed: ort.bundle.min.mjs, which
 * Transformers.js pulls in, looks for ort-wasm-simd-threaded.jsep.wasm.
 * The plain ort-wasm-simd-threaded.wasm was laid out next to it, but
 * ORT never looked for it — and the crash read as 'Unable to get model
 * file path or buffer', i.e. pointed at the model instead of the
 * runtime.
 */
export const ORT_FILES: Record<string, string> = {
  // Which variant ORT demands depends on which of its builds ends up
  // loaded (ort.bundle vs ort.webgpu.bundle), and that is the library's
  // own decision. We lay out both: 40 MB of copies is cheaper than a
  // 'no available backend found' crash on someone else's machine.
  'ort-wasm-simd-threaded.jsep.wasm': vendor('ort-wasm-simd-threaded.jsep.wasm'),
  'ort-wasm-simd-threaded.jsep.mjs': vendor('ort-wasm-simd-threaded.jsep.mjs'),
  'ort-wasm-simd-threaded.asyncify.wasm': vendor('ort-wasm-simd-threaded.asyncify.wasm'),
  'ort-wasm-simd-threaded.asyncify.mjs': vendor('ort-wasm-simd-threaded.asyncify.mjs'),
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
 * Lays the libraries out so that a dynamic import finds them at a
 * stable path.
 *
 * The layout mirrors the node_modules structure, because
 * transformers.web.js imports 'onnxruntime-web' BY PACKAGE NAME, and
 * the resolver looks for it in the nearest node_modules up the tree.
 * Returns the path to transformers.web.js itself.
 */
export async function materializeLib(): Promise<string> {
  const { tmpdir } = await import('node:os');
  const { mkdir } = await import('node:fs/promises');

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

