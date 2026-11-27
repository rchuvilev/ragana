#!/usr/bin/env bun
// Building the npm package: bun scripts/build-npm.ts -> dist-npm/
//
// ⚠️ THIS USED TO SHIP BINARIES — four of them at ~520 MB each, about
// 2 GB in total, which this very script warned was "indecent for npm".
// It now ships the SOURCES and lets npm install bun, which is the only
// runtime the shipped code uses anyway. The package is a few hundred
// KB; the embedding model (113 MB) is fetched by ensureAssets() on the
// first command that needs it.
//
// The binaries have not gone anywhere — they are what
// scripts/build-desktop.ts produces, for GitHub Releases.

import { chmod, cp, mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { ROOT, C, say, mb, version, freshDist, copy } from './common.ts';

const ver = await version();
say('building the npm package -> dist-npm (sources + bun as a dependency)');
const dist = await freshDist('dist-npm');

// What the program is: src/ needs core/ and types/; templates/ holds
// the launcher and the files the plugin build reads.
for (const dir of ['src', 'core', 'types']) {
  await cp(join(ROOT, dir), join(dist, dir), { recursive: true });
}
// tools/ carries setup-model.sh, which ensureAssets() reaches for when
// the model is missing — without it the package can never prepare
// itself on a user's machine.
await mkdir(join(dist, 'tools'), { recursive: true });
for (const file of ['setup-model.sh', 'vendor.sh', 'setup-tools.sh']) {
  await copy(join(ROOT, 'tools', file), join(dist, 'tools', file));
}

// The launcher is copied from templates/ rather than written as a
// string inside TypeScript: that is a sure way to get a bug that only
// shows up for the user.
await copy(join(ROOT, 'templates', 'launcher-npm.js'), join(dist, 'launcher.js'));
await chmod(join(dist, 'launcher.js'), 0o755);
await copy(join(ROOT, 'README.md'), join(dist, 'README.md'));

await Bun.write(join(dist, 'package.json'), JSON.stringify({
  name: 'ragana',
  version: ver,
  description: 'Local RAG over your documents: citations with a page number and a timecode, '
    + 'and a prompt hook that feeds them to Claude Code.',
  keywords: ['rag', 'search', 'embeddings', 'ocr', 'offline', 'local', 'cli', 'mcp', 'claude'],
  license: 'MIT',
  author: 'hexstack',
  repository: { type: 'git', url: 'git+https://github.com/hexstack-apps/ragana.git' },
  homepage: 'https://github.com/hexstack-apps/ragana#readme',
  // 🔴 "type": "module" is what makes launcher.js an ES module — see the
  // comment in templates/launcher-npm.js. Do not drop it to "fix" an
  // import error; fix the import.
  type: 'module',
  bin: { ragana: './launcher.js' },
  // ensureAssets() runs exactly `npm run setup` when the model is
  // missing, so the package needs that script to exist — with `e5`,
  // which skips Florence's 275 MB (optional since its files left
  // src/assets.ts). First npx run: 113 MB, not 388.
  scripts: {
    setup: 'sh tools/setup-model.sh models e5 && sh tools/vendor.sh',
  },
  files: ['launcher.js', 'src/', 'core/', 'types/', 'tools/', 'README.md'],
  dependencies: {
    '@huggingface/transformers': '^4.3.2',
    bun: '^1.4.5',
  },
  engines: { node: '>=18' },
  os: ['darwin', 'linux', 'win32'],
  cpu: ['x64', 'arm64'],
}, null, 2) + '\n');

await Bun.write(join(dist, 'REQUIREMENTS.md'), [
  '# System dependencies',
  '',
  'The embedding model is downloaded on first use. Some formats also need',
  'external programs:',
  '',
  '```sh',
  '# Debian/Ubuntu',
  'sudo apt install tesseract-ocr tesseract-ocr-rus poppler-utils ffmpeg imagemagick',
  '# macOS',
  'brew install tesseract tesseract-lang poppler ffmpeg imagemagick',
  '```',
  '',
  'Text, Markdown, CSV and PDFs with a text layer work without them.',
  '',
].join('\n'));

// The size is the point of this build, so it is reported.
const glob = new Bun.Glob('**/*');
let bytes = 0;
let files = 0;
for await (const rel of glob.scan({ cwd: dist, onlyFiles: true })) {
  bytes += Bun.file(join(dist, rel)).size;
  files++;
}
console.log(C.g(`\ndone: dist-npm/ (${files} files, ${mb(bytes)})`));
console.log(C.dim('  try it: cd dist-npm && npm install && node launcher.js --help'));
