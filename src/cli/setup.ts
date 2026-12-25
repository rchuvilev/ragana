// Checking that the machine is prepared.
//
// WHY THIS LIVES IN THE PROGRAM AND NOT ONLY IN THE README. models/ and
// vendor/ are not in the repository (388 MB, and three of the files step
// over GitHub's hard 100 MB limit). While src/cli/assets.ts named them
// with a STATIC `with { type: 'file' }` import, a fresh clone gave
//
//   error: Cannot find module '../../temp/models/.../model_quantized.onnx'
//          from '/.../src/assets.ts'
//
// that is, a message about a module where the cause was an unprepared
// environment. It broke every command, including --index from the TUI.
// The imports are gone (see assets.ts) but the check is the reason they
// could go: this is what now says "not prepared" in those words, and
// what an `npx ragana --search` hits on a user's machine — so the
// program prepares itself instead of only complaining.
//
// 🔴 THE FILES LIVE IN `~/.ragana`, NOT IN THE PACKAGE, and the two
// roots in this file are not interchangeable: `PKG` is where the
// `tools/*.sh` scripts are, `storeDir()` is where they put what they
// fetch. They were the same directory until npx made every upgrade
// re-download 520 MB.

import { join } from 'node:path';
import { mkdir, rename, stat } from 'node:fs/promises';
import { C } from './colors.ts';
import { storeDir } from './projects.ts';

/** The package — the scripts in `tools/` are run from here. */
const PKG = new URL('../..', import.meta.url).pathname;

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
  /** The file whose presence shows the resource is ready, under the store. */
  marker: string;
}

export const ASSETS: readonly Asset[] = [
  {
    name: 'multilingual-e5-small',
    purpose: 'semantic search, 113 MB',
    marker: 'models/multilingual-e5-small/onnx/model_quantized.onnx',
  },
  {
    // No longer optional, and the OCR path is why: with the engine
    // picker gone, an image tesseract finds no text in is described by
    // Florence as a matter of course. "Optional" meant that path broke
    // on a machine that looked prepared.
    name: 'florence-2-base',
    purpose: 'image descriptions, 275 MB',
    marker: 'models/florence-2-base/onnx/vision_encoder_quantized.onnx',
  },
  {
    // 🔴 IT USED TO COME FROM A CDN "ON FIRST USE", and the web build
    // of Transformers.js has no filesystem cache (env.useFS = false in
    // runtime.ts) — so first use was EVERY PROCESS: 77 MB per indexing
    // run that touches a video, and a hard failure with no network.
    name: 'whisper-base',
    purpose: 'speech transcription, 77 MB',
    marker: 'models/whisper-base/onnx/encoder_model_quantized.onnx',
  },
  {
    name: 'onnxruntime',
    purpose: 'running the models (WASM), 54 MB',
    // The LAST thing tools/vendor.sh produces, and the script is set -e:
    // this file existing means every download before it succeeded.
    marker: 'vendor/ort-common.mjs',
  },
  {
    name: '@huggingface/transformers',
    purpose: 'loading and running the models',
    // vendor/, not node_modules: only this one file is ever loaded, and
    // the package behind it costs 315 MB that never runs.
    marker: 'vendor/transformers.web.js',
  },
];

export interface AssetInfo extends Asset {
  ok: boolean;
  /** Where the resource comes from on this run. */
  where: 'disk' | 'missing';
}

/** State of the resources: every one of them is a file on disk. */
export async function assetStatus(root = storeDir()): Promise<AssetInfo[]> {
  const out: AssetInfo[] = [];
  for (const a of ASSETS) {
    const ok = await Bun.file(join(root, a.marker)).exists();
    out.push({ ...a, ok, where: ok ? 'disk' : 'missing' });
  }
  return out;
}

/**
 * What has to be there before a command can run.
 *
 * 🔴 ALL OF THEM, and two of them were exceptions until the features
 * behind them stopped being exceptional: Florence is on the ordinary
 * OCR path now that the engine picker is gone, and whisper was being
 * re-downloaded on every process because "on first use" has no cache
 * to be second against. An asset left out of this list is one the
 * interface reports as ready and the index then fails on.
 */
export async function missingAssets(root = storeDir()): Promise<string[]> {
  const missing: string[] = [];
  for (const a of ASSETS) {
    if (!(await Bun.file(join(root, a.marker)).exists())) missing.push(a.marker);
  }
  return missing;
}

/** Whether one named asset is on disk — the feature that needs it asks. */
export async function assetReady(name: string, root = storeDir()): Promise<boolean> {
  const asset = ASSETS.find((a) => a.name === name);
  if (!asset) return false;
  return Bun.file(join(root, asset.marker)).exists();
}

/**
 * Everything `--setup` and the interface's button install, in order.
 *
 * 🔴 NOT `npm run setup`. That one starts with `npm install`, which is
 * a developer's step: in a package installed from npm there is nothing
 * to install and the devDependencies it would pull are the 315 MB this
 * project went to some trouble NOT to ship. These are the same scripts
 * that command ends with, run directly — they are in `files`, so they
 * exist wherever the package does.
 *
 * 🔴 EVERYTHING THE PROGRAM USES, with nothing held back. The first
 * version fetched the embedder alone and left Florence and whisper to
 * "first use" — which meant a machine the interface called ready went
 * to the network in the middle of an indexing run, or failed there
 * with no network at all. Whatever a feature needs is on disk before
 * the menu appears.
 */
const setupSteps = (store: string): ReadonlyArray<{ what: string; argv: string[] }> => [
  { what: 'the models (~465 MB)', argv: ['sh', 'tools/setup-model.sh', join(store, 'models')] },
  { what: 'the ONNX runtime (54 MB)', argv: ['sh', 'tools/vendor.sh', join(store, 'vendor')] },
  // Never fatal, and it is the one step that may install nothing: it
  // uses brew where there is one and otherwise prints the command,
  // because asking for a sudo password from an install script is not
  // something a search tool should do.
  { what: 'the external programs', argv: ['sh', 'tools/setup-tools.sh'] },
];

/**
 * Moves a store the older layout left inside the package.
 *
 * 🔴 A RENAME IS 520 MB CHEAPER THAN A DOWNLOAD, and every copy
 * installed before this layout has one: `temp/models` and `temp/vendor`
 * next to the sources. Guarded by the destination — an existing store
 * is never written over — and silent on failure, because the only way
 * it can fail is a cross-device rename, where fetching again is the
 * correct answer rather than an error.
 */
async function adoptLocalAssets(store: string): Promise<void> {
  const there = (p: string): Promise<boolean> => stat(p).then(() => true).catch(() => false);
  for (const name of ['models', 'vendor']) {
    const from = join(PKG, 'temp', name);
    const to = join(store, name);
    if (!(await there(from)) || await there(to)) continue;
    await mkdir(store, { recursive: true });
    await rename(from, to).catch(() => { /* another device: fetch instead */ });
  }
}

/**
 * Runs the preparation, streaming what the scripts say.
 *
 * Each line is relayed rather than collected: this takes minutes on a
 * slow connection, and a progress line that never moves is how a
 * working program comes to look hung.
 */
export async function runSetup(store = storeDir()): Promise<number> {
  const { relayProgress } = await import('./progress.ts');
  await adoptLocalAssets(store);
  for (const step of setupSteps(store)) {
    relayProgress(`installing ${step.what}…`);
    // cwd is the PACKAGE: that is where `tools/` is. Where the files
    // land is the argument, and it is somewhere else entirely.
    const proc = Bun.spawn(step.argv, { cwd: PKG, stdout: 'pipe', stderr: 'pipe' });
    const pump = async (stream: ReadableStream<Uint8Array>): Promise<void> => {
      const decoder = new TextDecoder();
      let rest = '';
      for await (const chunk of stream) {
        rest += decoder.decode(chunk, { stream: true });
        const lines = rest.split('\n');
        rest = lines.pop() ?? '';
        for (const line of lines) relayProgress(line);
      }
      relayProgress(rest);
    };
    await Promise.all([pump(proc.stdout), pump(proc.stderr)]);
    const code = await proc.exited;
    if (code !== 0) {
      console.error(C.r(`${step.argv.join(' ')} failed with code ${code}`));
      return code;
    }
  }
  return 0;
}

/**
 * Prepares the environment when it is not ready. Idempotent and cheap:
 * in a prepared tree this is five file lookups.
 *
 * It runs `runSetup` — the same thing the interface's button does, and
 * NOT `npm run setup`, which opens with an `npm install` that has
 * nothing to install in a published package. There used to be a
 * narrower variant here that fetched the embedder alone; what it saved
 * was a download that then happened mid-index instead.
 *
 * @returns true when something had to be installed
 */
export async function ensureAssets(): Promise<boolean> {
  if ((await missingAssets()).length === 0) return false;

  // An upgrade is the common case here, not a fresh machine: npx gives
  // each version its own directory, so the store the previous one
  // filled is still on disk, inside it. Adopting it BEFORE anything is
  // printed keeps that path silent, which is what it is — a rename.
  await adoptLocalAssets(storeDir());
  const missing = await missingAssets();
  if (missing.length === 0) return false;

  console.log(C.y('environment is not prepared, missing:'));
  for (const m of missing) console.log(C.dim(`  ${m}`));
  console.log();

  // 🔴 THE EXTERNAL PROGRAMS GO IN HERE AND NOWHERE ELSE. They cannot
  // be a gate of their own: unlike the models they may legitimately
  // never arrive — brew is absent, the person declined — so a check
  // that fired on their absence would nag on every command forever.
  // Keyed on the MODELS, it fires once, and while it is installing
  // anyway it is the one moment where offering the rest costs nothing.
  if ((await runSetup()) !== 0) {
    throw new Error('preparation failed — run `ragana --setup` by hand');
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
