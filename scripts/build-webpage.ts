#!/usr/bin/env bun
// Building the web page: bun scripts/build-webpage.ts -> dist-webpage/
//
// The same code base as the binary: core/*.mjs run in Node and in the
// browser unchanged — verified by running them in a real WebView.
//
// The difference from the desktop: the model is NOT embedded. 113 MB in
// an HTML page would mean 113 MB of traffic on every open; in the
// browser Transformers.js caches it itself after the first download
// from a CDN.

import { mkdir, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { ROOT, C, say, mb, version, freshDist, copy } from './common.ts';

const ver = await version();
say('building the web page -> dist-webpage');
const dist = await freshDist('dist-webpage');

// --- the core ---
await mkdir(join(dist, 'core'), { recursive: true });
const coreFiles = (await readdir(join(ROOT, 'core'))).filter((f) => f.endsWith('.mjs'));
for (const f of coreFiles) {
  await copy(join(ROOT, 'core', f), join(dist, 'core', f));
}
console.log(`  core/: ${coreFiles.length} modules`);

// --- the web layer ---
for (const f of ['index.html', 'style.css', 'app.js', 'pdf-web.js', 'ui.js', 'icon.png']) {
  await copy(join(ROOT, 'web', f), join(dist, f));
}

// 🔴 THE IMPORT PATHS MUST BE REWRITTEN. In the repository web/app.js
// imports '../core/...' because the core sits one level up. In the
// build the layout is FLAT: core/ next to app.js. Without the fix the
// '../core/' path leads OUTSIDE the site, the module does not load
// ('Failed to fetch dynamically imported module'), and the page
// renders while not a single button works — the failure is silent,
// NOTHING appears in the console on a click.
//
// The APK and the Chrome extension did this from the start
// (tools/build-apk.sh, tools/build-extension.sh); the web build did not.
const appPath = join(dist, 'app.js');
const appSrc = await Bun.file(appPath).text();
const rewritten = (appSrc.match(/from '\.\.\//g) ?? []).length;
// We rewrite ANY path one level up, not only core/: tomorrow there
// will be a './web/…' or another directory, and the rule has to hold.
const fixed = appSrc.replaceAll("from '../", "from './");
await Bun.write(appPath, fixed);

// The control runs AFTER writing, over the final content: checking the
// source is pointless — there the paths are supposed to be relative.
const check = await Bun.file(appPath).text();
if (check.includes("from '../")) {
  throw new Error('paths like ../ remain in app.js — the module will not load');
}
console.log(`  the web layer: 6 files, paths rewritten: ${rewritten}`);

// --- the PWA manifest ---
// Needed so the page can be "installed" onto a phone and opened as an
// app, without an address bar.
await Bun.write(join(dist, 'manifest.webmanifest'), JSON.stringify({
  // id and scope are RELATIVE: the page lives in a subfolder
  // (rchuvilev.github.io/ragana/), and an absolute '/ragana/' would
  // break when opened from another host or locally.
  id: './',
  name: 'ragana — document search',
  short_name: 'ragana',
  description: 'Local RAG over your files. Nothing leaves the device.',
  start_url: './index.html',
  scope: './',
  display: 'standalone',
  background_color: '#111318',
  theme_color: '#111318',
  lang: 'ru',
  icons: [
    { src: './icon-192.png', sizes: '192x192', type: 'image/png' },
    { src: './icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'any maskable' },
  ],
}, null, 2));

// The PWA icons
for (const [size, name] of [[192, 'icon-192.png'], [512, 'icon-512.png']] as const) {
  const proc = Bun.spawn([
    'magick', join(ROOT, 'assets', 'icon-source.jpg'),
    '-resize', `${size}x${size}`, '-strip', join(dist, name),
  ], { stdout: 'ignore', stderr: 'pipe' });
  if ((await proc.exited) !== 0) {
    console.log(C.y(`  the ${name} icon was not created (no magick?)`));
  }
}

// --- service worker ---
// It caches only our own files. The model (113 MB) is deliberately NOT
// cached here: Transformers.js keeps it in its own Cache Storage, and
// duplicating it would eat twice the space.
await Bun.write(join(dist, 'sw.js'), `// ragana ${ver}
const CACHE = 'ragana-${ver}';
const ASSETS = [
  './', './index.html', './style.css', './app.js', './pdf-web.js',
  './manifest.webmanifest', './icon.png', './ui.js',
${coreFiles.map((f) => `  './core/${f}',`).join('\n')}
];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(ASSETS)));
  self.skipWaiting();
});

self.addEventListener('activate', (e) => {
  // Old cache versions are deleted, otherwise a page update never
  // reaches the user: they keep seeing the previous build.
  e.waitUntil(
    caches.keys().then((keys) => Promise.all(
      keys.filter((k) => k !== CACHE).map((k) => caches.delete(k)),
    )).then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  // We do not intercept other domains (the model's CDN): they have their own cache rules
  if (url.origin !== self.location.origin) return;
  e.respondWith(
    caches.match(e.request).then((hit) => hit ?? fetch(e.request)),
  );
});
`);

// Wire the manifest and the worker into the page
const htmlPath = join(dist, 'index.html');
let html = await Bun.file(htmlPath).text();
html = html.replace(
  '<link rel="stylesheet" href="style.css">',
  '<link rel="stylesheet" href="style.css">\n'
  + '<link rel="manifest" href="manifest.webmanifest">\n'
  + '<link rel="icon" href="icon-192.png">',
);
html = html.replace(
  '</body>',
  '<script>\n'
  + "if ('serviceWorker' in navigator) {\n"
  + "  addEventListener('load', () => navigator.serviceWorker.register('sw.js'));\n"
  + '}\n'
  + '</script>\n</body>',
);
await Bun.write(htmlPath, html);

// --- a check: there must be no external links except the model's CDN ---
const appJs = await Bun.file(join(dist, 'app.js')).text();
const externals = [...appJs.matchAll(/https?:\/\/[^'"`\s)]+/g)].map((m) => m[0]);
// esm.sh is allowed: React comes from there as ESM, with no build step
const unexpected = externals.filter(
  (u) => !u.includes('cdn.jsdelivr.net') && !u.includes('esm.sh'),
);
if (unexpected.length > 0) {
  console.log(C.y(`  external links: ${unexpected.slice(0, 3).join(', ')}`));
}

let total = 0;
for (const f of await readdir(dist, { recursive: true, withFileTypes: true } as any) as any) {
  if (f.isFile?.()) total += Bun.file(join(f.parentPath ?? dist, f.name)).size;
}

await Bun.write(join(dist, 'README.md'), [
  '# ragana — the web version',
  '',
  'Static files: put them on any host or open them locally.',
  '',
  '```sh',
  'python3 -m http.server 8080 --directory dist-webpage',
  '# http://127.0.0.1:8080/index.html',
  '```',
  '',
  '## Which formats work',
  '',
  '| format | web | binary |',
  '|---|---|---|',
  '| txt, md, csv, html | ✅ | ✅ |',
  '| **PDF with a text layer** | ✅ parsed in the browser | ✅ |',
  '| scanned PDF (no text) | ❌ needs OCR | ✅ tesseract page by page |',
  '| png, jpg, scan, photo | ❌ needs OCR | ✅ tesseract, 66 languages |',
  '| mp3, mp4, audio, video | ❌ needs ffmpeg | ✅ whisper + timecodes |',
  '',
  'In the browser a PDF is parsed entirely by our own code: decompression',
  'through `DecompressionStream`, the ASCII85 and Flate filters, and the',
  'ToUnicode map for non-ASCII characters. Verified on a real file — 4354',
  'characters in 34 ms, with Cyrillic and typography preserved.',
  '',
  'The rest requires SYSTEM utilities that do not exist in a browser:',
  '`tesseract` for images, `ffmpeg` for media. In theory tesseract.js could',
  'be used, but that is 5 MB of WASM plus 2-15 MB per language — a bad',
  'trade for a page that currently weighs 0.4 MB.',
  '',
  'On an unsupported file the web version refuses EXPLICITLY, saying what',
  'exactly is needed and where it does work — instead of skipping silently.',
  '',
  '## Other differences',
  '',
  '| | web | binary |',
  '|---|---|---|',
  '| the model | from a CDN, cached | embedded in the file (520 MB) |',
  '| documents | a folder picker in the browser | the `ragana/knowledgebase` folder |',
  '| the index | IndexedDB | `ragana-db.sqlite` |',
  '| search history | IndexedDB | `searches/*.json` files |',
  '| `*.md` transcripts | not created | next to the original |',
  '| agent integration | none | a prompt hook and a skill |',
  '',
  'Transcripts are not written on the web as a matter of principle:',
  '`showDirectoryPicker` grants READ-ONLY access, and writing next to the',
  "documents is possible only with a separate permission from the user.",

  '',
  '## Browser requirements',
  '',
  '- IndexedDB (the index storage)',
  '- `crypto.subtle` (file hashes) — only over `https://` or on `localhost`',
  '- `DecompressionStream` (PDF parsing)',
  '- the File System Access API — for choosing a folder; without it the',
  '  fallback of picking individual files is available',
  '',
].join('\n'));

console.log(C.g(`\ndone: dist-webpage/ (${mb(total)})`));
