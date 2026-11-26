#!/usr/bin/env bun
// Building the npm package: bun scripts/build-npm.ts -> dist-npm/
//
// The package contains FOUR binaries plus a launcher that picks the
// right one by platform — the same approach as in
// claude-plugin-grimoire.
//
// ⚠️ THE SIZE: four binaries of ~520 MB each = ~2 GB. For npm that is
// beyond reasonable (the package limit is 2 GB, but even 500 MB is
// already indecent). So by default ONE platform is built — the current
// one — and the full set only with the --all flag, for distribution
// through GitHub Releases.

import { chmod, mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import {
  TARGETS, ROOT, C, say, mb, version, ensureVendor, freshDist, compile, copy,
} from './common.ts';

const all = process.argv.includes('--all');
const ver = await version();
await ensureVendor();

say(`building the npm package -> dist-npm${all ? ' (every platform)' : ' (the current platform)'}`);
const dist = await freshDist('dist-npm');
await mkdir(join(dist, 'bin'), { recursive: true });

// The binaries' names carry the platform so the launcher finds them
// without guessing.
const BINARIES: Record<string, string> = {
  'mac:intel': 'ragana-darwin-x64',
  'mac:silicon': 'ragana-darwin-arm64',
  win: 'ragana-win32-x64.exe',
  linux: 'ragana-linux-x64',
};

function currentTargetId(): string {
  if (process.platform === 'win32') return 'win';
  if (process.platform === 'darwin') {
    return process.arch === 'arm64' ? 'mac:silicon' : 'mac:intel';
  }
  return 'linux';
}

const ids = all ? Object.keys(TARGETS) : [currentTargetId()];
let total = 0;

for (const id of ids) {
  const target = TARGETS[id]!;
  const name = BINARIES[id]!;
  console.log(C.dim(`  ${id} -> bin/${name}`));
  const built = await compile(
    { ...target, binary: join('bin', name) }, dist,
  );
  if (!name.endsWith('.exe')) await chmod(built.path, 0o755);
  total += built.bytes;
  console.log(`    ${mb(built.bytes)}`);
}

// --- the launcher ---
// Copied from templates/: writing JS as a string inside TypeScript is a
// sure way to get a bug that only shows up for the user.
await copy(join(ROOT, 'templates', 'launcher-npm.js'), join(dist, 'launcher.js'));
await chmod(join(dist, 'launcher.js'), 0o755);

// --- package.json ---
await Bun.write(join(dist, 'package.json'), JSON.stringify({
  name: 'ragana',
  version: ver,
  description: 'Local RAG over your documents: citations with a page number and a timecode. Everything inside a single file.',
  keywords: ['rag', 'search', 'embeddings', 'ocr', 'offline', 'local', 'cli'],
  license: 'MIT',
  author: 'hexstack',
  repository: { type: 'git', url: 'git+https://github.com/hexstack-apps/ragana.git' },
  homepage: 'https://github.com/hexstack-apps/ragana#readme',
  bin: { ragana: './launcher.js' },
  files: ['launcher.js', 'bin/', 'README.md', 'REQUIREMENTS.md'],
  engines: { node: '>=18' },
  os: ['darwin', 'linux', 'win32'],
  cpu: ['x64', 'arm64'],
}, null, 2));

await copy(join(ROOT, 'README.md'), join(dist, 'README.md'));

await Bun.write(join(dist, 'REQUIREMENTS.md'), [
  '# System dependencies',
  '',
  'The model and the runtime are inside the binary. Some formats need utilities:',
  '',
  '```sh',
  '# Debian/Ubuntu',
  'sudo apt install tesseract-ocr tesseract-ocr-rus poppler-utils ffmpeg imagemagick',
  '# macOS',
  'brew install tesseract tesseract-lang poppler ffmpeg imagemagick',
  '```',
  '',
  'Text, Markdown and CSV work without them.',
  '',
].join('\n'));

console.log(C.g(`\ndone: dist-npm/ (${ids.length} binaries, ${mb(total)})`));
if (!all) {
  console.log(C.dim('  for every platform: bun scripts/build-npm.ts --all'));
}
if (total > 100 * 1024 * 1024) {
  console.log(C.y(`  WARNING: ${mb(total)} is large for npm, distribute through Releases`));
}
