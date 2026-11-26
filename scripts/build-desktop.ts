#!/usr/bin/env bun
// Building one desktop target: bun scripts/build-desktop.ts <target>
//
// One script for all four platforms rather than four copies: the
// difference between them comes down to the bunTarget field and the
// accompanying files (icon, .desktop, .app). Duplicating 4 files for
// that means fixing a bug in four places later.

import { chmod, mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import {
  TARGETS, ROOT, C, say, mb, version, ensureVendor, freshDist, compile, copy,
} from './common.ts';

const id = process.argv[2];
const target = id ? TARGETS[id] : undefined;

if (!target) {
  console.error(C.r(`give a target: ${Object.keys(TARGETS).join(' | ')}`));
  process.exit(2);
}

const ver = await version();
await ensureVendor();

say(`building ${target.id} -> ${target.dist}`);
const dist = await freshDist(target.dist);

// 🔴 --windows-icon WORKS ONLY WHEN BUILDING ON WINDOWS:
// 'error: Using --windows-icon is only available when compiling on Windows'.
// Verified by attempting a cross build from here. So when building
// outside Windows the icon is not embedded, and the folder receives the
// .ico plus a ready rcedit command — silently shipping a binary with no
// icon is not acceptable.
const onWindows = process.platform === 'win32';
const extra: string[] = [];
if (target.id === 'win' && onWindows) {
  extra.push(
    `--windows-icon=${join(ROOT, 'assets', 'ragana.ico')}`,
    '--windows-title=ragana',
    '--windows-publisher=hexstack',
    `--windows-version=${ver}.0`,
    '--windows-description=Local RAG over your documents',
  );
}

const built = await compile(target, dist, extra);
if (!target.binary.endsWith('.exe')) await chmod(built.path, 0o755);
console.log(`  ${target.binary}  ${mb(built.bytes)}`);

// --- the platform's accompanying files ---

if (target.id === 'win') {
  await copy(join(ROOT, 'assets', 'ragana.ico'), join(dist, 'ragana.ico'));
  if (!onWindows) {
    console.log(C.y('  the icon is NOT embedded: --windows-icon is available only on Windows'));
    await Bun.write(join(dist, 'set-icon.cmd'), [
      '@echo off',
      'REM Embeds the icon into an already built .exe.',
      'REM Needed because bun can only do it when building ON Windows.',
      `npx rcedit ragana.exe --set-icon ragana.ico ^`,
      `  --set-version-string ProductName ragana ^`,
      `  --set-version-string CompanyName hexstack ^`,
      `  --set-file-version ${ver}.0`,
      '',
    ].join('\r\n'));
    console.log(C.dim('  set-icon.cmd added — run it on Windows'));
  }
}

if (target.id.startsWith('mac')) {
  // Mach-O has no resource section, the .app bundle carries the icon
  const app = join(dist, 'ragana.app');
  const proc = Bun.spawn(
    ['sh', join(ROOT, 'tools', 'make-app.sh'), built.path, app],
    { cwd: ROOT, stdout: 'inherit', stderr: 'inherit' },
  );
  await proc.exited;
}

if (target.id === 'linux') {
  // ELF has no place for an icon either — the .desktop shortcut carries it
  await Bun.write(join(dist, 'ragana.desktop'), [
    '[Desktop Entry]',
    'Type=Application',
    'Version=1.0',
    'Name=ragana',
    'GenericName=Local document search',
    'Comment=RAG over your files: citations with a page number and a timecode',
    'Exec=ragana --gui',
    'Icon=ragana',
    'Terminal=true',
    'Categories=Utility;Office;',
    'Keywords=rag;search;documents;',
    '',
  ].join('\n'));
  await copy(join(ROOT, 'assets', 'ragana.png'), join(dist, 'ragana.png'));
  await Bun.write(join(dist, 'install.sh'), [
    '#!/bin/sh',
    '# Installs ragana into the user directories.',
    'set -e',
    'mkdir -p "$HOME/.local/bin" "$HOME/.local/share/applications"',
    'mkdir -p "$HOME/.local/share/icons/hicolor/256x256/apps"',
    'install -m 755 ragana "$HOME/.local/bin/ragana"',
    'install -m 644 ragana.png "$HOME/.local/share/icons/hicolor/256x256/apps/ragana.png"',
    'install -m 644 ragana.desktop "$HOME/.local/share/applications/ragana.desktop"',
    'command -v update-desktop-database >/dev/null && \\',
    '  update-desktop-database "$HOME/.local/share/applications" || true',
    'echo "installed: ~/.local/bin/ragana"',
    '',
  ].join('\n'));
  await chmod(join(dist, 'install.sh'), 0o755);
}

// The system dependencies are stated in every folder: without
// tesseract and ffmpeg some formats will not be processed, and it is
// better to learn that in advance.
await Bun.write(join(dist, 'REQUIREMENTS.md'), [
  '# System dependencies',
  '',
  'The model, the runtime and Florence-2 are **inside the binary** — there is',
  'nothing to download. But some formats need system utilities:',
  '',
  '| utility | what for | without it |',
  '|---|---|---|',
  '| `tesseract` + languages | text in images and scans | images are not indexed |',
  '| `pdftotext`, `pdftoppm` | PDF | PDFs are not indexed |',
  '| `ffmpeg` | audio and video | media is not transcribed |',
  '| `magick` | image preparation for Florence-2 | no image descriptions |',
  '',
  '```sh',
  '# Debian/Ubuntu',
  'sudo apt install tesseract-ocr tesseract-ocr-rus poppler-utils ffmpeg imagemagick',
  '# macOS',
  'brew install tesseract tesseract-lang poppler ffmpeg imagemagick',
  '# Windows (scoop)',
  'scoop install tesseract poppler ffmpeg imagemagick',
  '```',
  '',
  'Text files (txt, md, csv, html) work without any utilities at all.',
  '',
].join('\n'));

console.log(C.g(`\ndone: ${target.dist}/`));
