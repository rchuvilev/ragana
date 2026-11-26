// A filesystem scanner for Node/CLI: builds a filesystem snapshot with
// hashes.
//
// The content is hashed, not the mtime — see core/snapshot.mjs. The
// price is measured: WebCrypto at 698 MB/s on this phone, 1 GB = 1.4 s,
// which is cheaper than four embeddings. fastSkip reuses the previous
// hash when both mtime AND size match, but that is an accelerator, not
// a condition for correctness.

import { readdir, readFile, stat } from 'node:fs/promises';
import { join, relative, sep } from 'node:path';
import { webcrypto } from 'node:crypto';
import { hashBytes, entry, fastSkip } from '../core/snapshot.mjs';
import { detect, isSupported, parserVersionFor, formatInfo } from '../core/formats.mjs';

/** Directories that are never indexed. */
const SKIP_DIRS = new Set([
  'node_modules', '.git', '.svn', '.hg', '__pycache__',
  '.cache', '.thumbnails', '.trash', 'build', 'dist',
]);

/**
 * A recursive directory walk.
 *
 * @param {string} root
 * @param {object} [opts]
 * @param {number} [opts.maxBytes] skip files larger than this (64 MB by default)
 * @param {Map<string, import('../types/index.js').FileEntry>} [opts.prev] the previous snapshot, for fastSkip
 * @param {(path: string) => void} [opts.onFile]
 * @returns {Promise<{files: Map<string, import('../types/index.js').FileEntry>, skipped: Array<{path: string, why: string}>}>}
 */
export async function scanDir(root, opts = {}) {
  const { maxBytes = 64 * 1024 * 1024, prev, onFile } = opts;
  /** @type {Map<string, import('../types/index.js').FileEntry>} */
  const files = new Map();
  /** @type {Array<{path: string, why: string}>} */
  const skipped = [];

  /** @param {string} dir */
  async function walk(dir) {
    /** @type {import('node:fs').Dirent[]} */
    let entries;
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch (e) {
      skipped.push({ path: dir, why: `not readable: ${String(e)}` });
      return;
    }
    for (const d of entries) {
      const full = join(dir, d.name);
      if (d.isDirectory()) {
        if (SKIP_DIRS.has(d.name) || d.name.startsWith('.')) continue;
        await walk(full);
        continue;
      }
      if (!d.isFile()) continue;
      if (d.name.startsWith('.')) continue;

      const rel = relative(root, full).split(sep).join('/');
      let st;
      try {
        st = await stat(full);
      } catch (e) {
        skipped.push({ path: rel, why: 'no access' });
        continue;
      }
      if (st.size > maxBytes) {
        skipped.push({ path: rel, why: `too large (${(st.size / 1048576).toFixed(1)} MB)` });
        continue;
      }
      if (st.size === 0) {
        skipped.push({ path: rel, why: 'empty' });
        continue;
      }

      const mtime = Math.floor(st.mtimeMs);
      const old = prev?.get(rel);

      // The fast path: mtime and size match — we reuse the hash.
      // Erring towards "check again" is safe, towards "skip" it is not.
      if (old && fastSkip({ size: st.size, mtime }, old)) {
        files.set(rel, old);
        onFile?.(rel);
        continue;
      }

      let bytes;
      try {
        bytes = await readFile(full);
      } catch {
        skipped.push({ path: rel, why: 'no access' });
        continue;
      }

      const head = bytes.subarray(0, 64);
      const format = detect(rel, head);
      if (!isSupported(format)) {
        skipped.push({ path: rel, why: `the ${format} format is not supported` });
        continue;
      }

      const hash = await hashBytes(webcrypto.subtle, new Uint8Array(bytes));
      const e = entry(rel, hash, st.size, mtime);
      e.format = format;
      e.parserVersion = parserVersionFor(format);
      files.set(rel, e);
      onFile?.(rel);
    }
  }

  await walk(root);
  return { files, skipped };
}

/**
 * Extracting text from a file.
 *
 * PDFs and images require separate parsers: a PDF needs its text layer,
 * images need OCR. While those are not wired in, the function says so
 * honestly instead of returning an empty string: a silently empty
 * document would look like a successfully indexed one.
 *
 * @param {string} root
 * @param {string} rel
 * @returns {Promise<string>}
 */
export async function readDocument(root, rel) {
  const full = join(root, rel);
  const bytes = await readFile(full);
  const format = detect(rel, bytes.subarray(0, 64));
  const info = formatInfo(format);

  if (info.kind === 'text') {
    return bytes.toString('utf8');
  }
  if (info.kind === 'pdf') {
    const { extractPdfText } = await import('./pdf.mjs');
    return extractPdfText(new Uint8Array(bytes));
  }
  throw new Error(
    `${rel}: the ${format} format requires ${info.ocr === true ? 'OCR' : 'a parser'} ` +
    `that is not wired in yet`,
  );
}
