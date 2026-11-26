// Checking that the working copy is prepared.
//
// WHY THIS LIVES IN THE PROGRAM AND NOT ONLY IN THE README. models/ and
// vendor/ are not in the repository (388 MB, and three of the files step
// over GitHub's hard 100 MB limit), while src/assets.ts embeds them with
// a STATIC `with { type: 'file' }` import. On a fresh clone that gave
//
//   error: Cannot find module '../models/.../model_quantized.onnx'
//          from '/.../src/assets.ts'
//
// that is, a message about a module where the cause was an unprepared
// environment. It broke every command, including --index from the TUI.
//
// IN THE COMPILED BINARY no check is made and none is needed: the files
// are already inside, and there is no tools/ next to it.

import { join } from 'node:path';
import { C } from './colors.ts';

const ROOT = new URL('..', import.meta.url).pathname;

/**
 * Embedded resources — ONE list, like TOOLS in src/tools.ts.
 *
 * Both the readiness check and the --status / TUI display come from
 * here. Two copies would drift apart, and a person would see "all
 * present" while something was missing.
 */
export interface Asset {
  name: string;
  purpose: string;
  /** The file whose presence shows the resource is ready. */
  marker: string;
}

export const ASSETS: readonly Asset[] = [
  {
    name: 'multilingual-e5-small',
    purpose: 'semantic search, 113 MB',
    marker: 'models/multilingual-e5-small/onnx/model_quantized.onnx',
  },
  {
    name: 'florence-2-base',
    purpose: 'image descriptions, 275 MB',
    marker: 'models/florence-2-base/onnx/vision_encoder_quantized.onnx',
  },
  {
    name: 'onnxruntime',
    purpose: 'running the models (WASM)',
    marker: 'vendor/ort-common.mjs',
  },
  {
    name: '@huggingface/transformers',
    purpose: 'loading and running the models',
    marker: 'node_modules/@huggingface/transformers/package.json',
  },
];

/** The model that is neither embedded nor installed by setup: it comes over the network. */
export const REMOTE_MODEL = {
  name: 'whisper-tiny|base|small',
  purpose: 'speech transcription (--media)',
  note: 'downloaded from a CDN on first use',
};

/** Running from sources: the bun interpreter, not a compiled binary. */
export function isDevRun(): boolean {
  return /[\\/]bun(\.exe)?$/.test(process.execPath);
}

export interface AssetInfo extends Asset {
  ok: boolean;
  /** Where the resource comes from on this run. */
  where: 'binary' | 'disk' | 'missing';
}

/**
 * State of the resources.
 *
 * 🔴 IN A COMPILED BINARY THERE IS NOTHING TO CHECK: the models are
 * embedded via `import … with { type: 'file' }`, no files sit next to
 * it, and looking for them on disk would give a false "MISSING" for a
 * perfectly working program. So there the answer is "binary" right
 * away, and the marker check applies only to runs from sources.
 */
export async function assetStatus(root = ROOT): Promise<AssetInfo[]> {
  const dev = isDevRun();
  const out: AssetInfo[] = [];
  for (const a of ASSETS) {
    if (!dev) {
      out.push({ ...a, ok: true, where: 'binary' });
      continue;
    }
    const ok = await Bun.file(join(root, a.marker)).exists();
    out.push({ ...a, ok, where: ok ? 'disk' : 'missing' });
  }
  return out;
}

export async function missingAssets(root = ROOT): Promise<string[]> {
  const missing: string[] = [];
  for (const a of ASSETS) {
    if (!(await Bun.file(join(root, a.marker)).exists())) missing.push(a.marker);
  }
  return missing;
}

/**
 * Prepares the environment when it is not ready. Idempotent and cheap:
 * in a prepared tree this is four file lookups.
 *
 * It runs exactly `npm run setup`, not the individual scripts: that way
 * there is one way to prepare, and a mismatch between what the README
 * says and what the program does is impossible.
 *
 * @returns true when something had to be installed
 */
export async function ensureAssets(): Promise<boolean> {
  if (!isDevRun()) return false;

  const missing = await missingAssets();
  if (missing.length === 0) return false;

  console.log(C.y('environment is not prepared, missing:'));
  for (const m of missing) console.log(C.dim(`  ${m}`));
  console.log(C.b('npm run setup') + C.dim(' — up to 388 MB, once'));
  console.log();

  const proc = Bun.spawn(['npm', 'run', 'setup'], {
    cwd: ROOT, stdout: 'inherit', stderr: 'inherit',
  });
  if ((await proc.exited) !== 0) {
    throw new Error('preparation failed — run `npm run setup` by hand');
  }

  // A successful exit code does not yet mean the files are there: the
  // script could have skipped part of the work. Check the same markers.
  const left = await missingAssets();
  if (left.length > 0) {
    throw new Error(`still missing after preparation: ${left.join(', ')}`);
  }

  console.log(C.g('environment is ready'));
  console.log();
  return true;
}
