// What every build script shares.
//
// Each target is built into ITS OWN dist-* folder so the builds do not
// overwrite each other: otherwise running two targets in parallel gives
// the binary of one under the name of the other, and the only way to
// tell is by its size.

import { mkdir, rm } from 'node:fs/promises';
import { join } from 'node:path';

export const ROOT = new URL('..', import.meta.url).pathname.replace(/\/$/, '');

export interface Target {
  /** The npm script's name without the build: prefix. */
  id: string;
  /** The destination folder. */
  dist: string;
  /** The bun build --target value, or null for the current system. */
  bunTarget: string | null;
  /** The executable's name inside dist. */
  binary: string;
}

export const TARGETS: Record<string, Target> = {
  'mac:intel': {
    id: 'mac:intel', dist: 'dist-mac-intel',
    bunTarget: 'bun-darwin-x64', binary: 'ragana',
  },
  'mac:silicon': {
    id: 'mac:silicon', dist: 'dist-mac-silicon',
    bunTarget: 'bun-darwin-arm64', binary: 'ragana',
  },
  win: {
    id: 'win', dist: 'dist-win',
    bunTarget: 'bun-windows-x64', binary: 'ragana.exe',
  },
  linux: {
    id: 'linux', dist: 'dist-linux',
    bunTarget: 'bun-linux-x64', binary: 'ragana',
  },
};

export const C = {
  b: (s: string) => `\x1b[1m${s}\x1b[0m`,
  dim: (s: string) => `\x1b[2m${s}\x1b[0m`,
  g: (s: string) => `\x1b[32m${s}\x1b[0m`,
  y: (s: string) => `\x1b[33m${s}\x1b[0m`,
  r: (s: string) => `\x1b[31m${s}\x1b[0m`,
};

export function say(msg: string): void {
  console.log(C.b(msg));
}

export function mb(bytes: number): string {
  return `${(bytes / 1048576).toFixed(1)} MB`;
}

/** The version from package.json — one source of truth for every build. */
export async function version(): Promise<string> {
  const pkg = await Bun.file(join(ROOT, 'package.json')).json();
  return pkg.version ?? '0.0.0';
}

/** Prepares vendor/ — without it the build fails on a missing ort-common. */
export async function ensureVendor(): Promise<void> {
  const marker = join(ROOT, 'vendor', 'ort-common.mjs');
  if (await Bun.file(marker).exists()) return;
  say('preparing vendor/');
  const proc = Bun.spawn(['sh', join(ROOT, 'tools', 'vendor.sh')], {
    cwd: ROOT, stdout: 'inherit', stderr: 'inherit',
  });
  if ((await proc.exited) !== 0) throw new Error('could not build vendor/');
}

/** A clean destination folder. */
export async function freshDist(dist: string): Promise<string> {
  const dir = join(ROOT, dist);
  await rm(dir, { recursive: true, force: true });
  await mkdir(dir, { recursive: true });
  return dir;
}

export interface BuildResult {
  path: string;
  bytes: number;
}

/**
 * Builds one binary.
 *
 * What is checked is not that a file appeared but its size: on a
 * compilation error bun can leave a truncated file behind, and `ls`
 * will show it as existing.
 */
export async function compile(
  target: Target, dist: string, extraArgs: string[] = [],
): Promise<BuildResult> {
  const out = join(dist, target.binary);
  const args = [
    'build', 'src/main.ts', '--compile', '--minify',
    ...(target.bunTarget ? [`--target=${target.bunTarget}`] : []),
    ...extraArgs,
    '--outfile', out,
  ];

  // process.execPath and not 'bun': the build runs through the very
  // interpreter that started this script — the project's own bun from
  // node_modules, not whatever happens to be in PATH.
  const proc = Bun.spawn([process.execPath, ...args], {
    cwd: ROOT, stdout: 'inherit', stderr: 'inherit',
  });
  if ((await proc.exited) !== 0) {
    throw new Error(`the ${target.id} build failed`);
  }

  const file = Bun.file(out);
  if (!(await file.exists())) throw new Error(`no file: ${out}`);
  // The lower bound: an empty Bun runtime weighs ~75 MB, so anything
  // under 50 MB is certainly a truncated build.
  if (file.size < 50 * 1024 * 1024) {
    throw new Error(`suspiciously small binary: ${mb(file.size)}`);
  }
  return { path: out, bytes: file.size };
}

/** Copies a file, creating the directories. */
export async function copy(from: string, to: string): Promise<void> {
  await mkdir(join(to, '..'), { recursive: true }).catch(() => {});
  await Bun.write(to, Bun.file(from));
}
