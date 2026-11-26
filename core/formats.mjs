// The format registry: which parser is responsible for an extension,
// and WHICH VERSION IT IS.
//
// The version is not cosmetic. When the PDF parser improves, file
// contents do not change => the hashes stay the same => the diff says
// "no work to do", and the index stays built by the old, worse version
// forever. Hence the staleness condition:
//     the hash changed  OR  parserVersion grew
// That is exactly why the registry lives in a separate table and the
// parser version is written into the file's record.
//
// Format detection goes BY CONTENT (magic bytes), while the extension
// is only a hint: on Android files arrive as `document(1)` with no
// extension, and a `.txt` turns out to be a PDF all the time.

/**
 * Signatures: [offset, bytes, format]. The order is the priority.
 * @type {ReadonlyArray<readonly [number, readonly number[], import('../types/index.js').Format]>}
 */
const MAGIC = /** @type {const} */ ([
  [0, [0x25, 0x50, 0x44, 0x46], 'pdf'],          // %PDF
  [0, [0xff, 0xd8, 0xff], 'jpeg'],
  [0, [0x89, 0x50, 0x4e, 0x47], 'png'],
  [0, [0x47, 0x49, 0x46, 0x38], 'gif'],
  [0, [0x42, 0x4d], 'bmp'],
  [0, [0x50, 0x4b, 0x03, 0x04], 'zip'],          // docx/xlsx/epub as well
  [8, [0x57, 0x45, 0x42, 0x50], 'webp'],         // RIFF....WEBP
  [4, [0x66, 0x74, 0x79, 0x70], 'heic'],         // ....ftyp
]);

/**
 * The format from the first bytes. null when unrecognised.
 * @param {Uint8Array} bytes
 * @returns {import('../types/index.js').Format | null}
 */
export function sniff(bytes) {
  for (const [off, sig, fmt] of MAGIC) {
    if (bytes.length < off + sig.length) continue;
    let ok = true;
    for (let i = 0; i < sig.length; i++) {
      if (bytes[off + i] !== sig[i]) { ok = false; break; }
    }
    if (ok) return fmt;
  }
  return null;
}

/**
 * The extension, lowercased and without the dot, or ''.
 * @param {string} path
 * @returns {string}
 */
export function extOf(path) {
  const base = path.slice(path.lastIndexOf('/') + 1);
  const dot = base.lastIndexOf('.');
  return dot <= 0 ? '' : base.slice(dot + 1).toLowerCase();
}

/** @type {Record<string, import('../types/index.js').Format>} */
const EXT_MAP = {
  txt: 'text', md: 'text', markdown: 'text', csv: 'text', log: 'text',
  json: 'text', xml: 'text', html: 'text', htm: 'text', rtf: 'text',
  pdf: 'pdf',
  jpg: 'jpeg', jpeg: 'jpeg', png: 'png', gif: 'gif', bmp: 'bmp',
  webp: 'webp', heic: 'heic', heif: 'heic', tif: 'tiff', tiff: 'tiff',
  docx: 'zip', epub: 'zip',
  // 🔴 Audio and video are KNOWN TO THE CORE, not only to
  // src/extract.ts. They used to be absent here, and the web version
  // classified mp3 as 'unknown' — so instead of a clear "transcription
  // is available in the desktop version" the user got "format not
  // supported". A divergence between the core and the platform layer:
  // one format table, not two.
  mp3: 'audio', wav: 'audio', m4a: 'audio', flac: 'audio', ogg: 'audio',
  opus: 'audio', aac: 'audio', wma: 'audio', aiff: 'audio',
  mp4: 'video', mkv: 'video', mov: 'video', avi: 'video', webm: 'video',
  m4v: 'video', wmv: 'video', flv: 'video', mpg: 'video', mpeg: 'video',
};

/**
 * The resulting format. Content OUTWEIGHS the extension, because an
 * extension can be faked or lost while magic bytes cannot.
 * Text has no signature, so it is detected separately.
 * @param {string} path
 * @param {Uint8Array | null | undefined} bytes
 * @returns {import('../types/index.js').Format}
 */
export function detect(path, bytes) {
  const sniffed = bytes ? sniff(bytes) : null;
  if (sniffed) return sniffed;
  const byExt = EXT_MAP[extOf(path)];
  if (bytes && looksLikeText(bytes)) return 'text';
  return byExt || 'unknown';
}

/**
 * The "this is text" heuristic: no zero bytes and few control
 * characters in the first kilobyte. UTF-8 with Cyrillic passes, a
 * binary does not.
 * @param {Uint8Array} bytes
 * @param {number} [probe]
 * @returns {boolean}
 */
export function looksLikeText(bytes, probe = 1024) {
  const n = Math.min(bytes.length, probe);
  if (n === 0) return true; // an empty file is harmless text
  let ctrl = 0;
  for (let i = 0; i < n; i++) {
    const b = bytes[i];
    if (b === undefined || b === 0) return false;
    const printable = b === 9 || b === 10 || b === 13 || b >= 32;
    if (!printable) ctrl++;
  }
  return ctrl / n < 0.05;
}

/** Groups: how a file turns into text at all. */
/** @type {Record<import('../types/index.js').Kind, import('../types/index.js').Kind>} */
export const KIND = {
  text: 'text',     // read directly
  pdf: 'pdf',       // the text layer, otherwise OCR page by page
  image: 'image',   // OCR only
  audio: 'audio',   // speech transcription
  video: 'video',   // the track -> speech transcription
  archive: 'archive',
  unknown: 'unknown',
};

/**
 * The registry. parserVersion is raised BY HAND when a parser changes
 * — that is what triggers reindexing of the affected files only.
 * @type {Record<import('../types/index.js').Format, import('../types/index.js').FormatInfo>}
 */
export const REGISTRY = {
  text:  { kind: KIND.text,    parser: 'plain',  parserVersion: 1, ocr: false },
  pdf:   { kind: KIND.pdf,     parser: 'pdf',    parserVersion: 1, ocr: 'fallback' },
  jpeg:  { kind: KIND.image,   parser: 'image',  parserVersion: 1, ocr: true },
  png:   { kind: KIND.image,   parser: 'image',  parserVersion: 1, ocr: true },
  gif:   { kind: KIND.image,   parser: 'image',  parserVersion: 1, ocr: true },
  bmp:   { kind: KIND.image,   parser: 'image',  parserVersion: 1, ocr: true },
  webp:  { kind: KIND.image,   parser: 'image',  parserVersion: 1, ocr: true },
  heic:  { kind: KIND.image,   parser: 'image',  parserVersion: 1, ocr: true },
  tiff:  { kind: KIND.image,   parser: 'image',  parserVersion: 1, ocr: true },
  audio: { kind: KIND.audio,   parser: 'asr',    parserVersion: 1, ocr: false },
  video: { kind: KIND.video,   parser: 'asr',    parserVersion: 1, ocr: false },
  zip:   { kind: KIND.archive, parser: null,     parserVersion: 0, ocr: false },
  unknown: { kind: KIND.unknown, parser: null,   parserVersion: 0, ocr: false },
};

/**
 * @param {string} fmt
 * @returns {import('../types/index.js').FormatInfo}
 */
export function formatInfo(fmt) {
  return REGISTRY[/** @type {import('../types/index.js').Format} */ (fmt)]
    || REGISTRY.unknown;
}

/**
 * Whether the format is supported at all.
 * @param {string} fmt
 * @returns {boolean}
 */
export function isSupported(fmt) {
  return formatInfo(fmt).parser !== null;
}

/**
 * The parser version for a file — part of the reindexing condition
 * alongside the content hash.
 * @param {string} fmt
 * @returns {number}
 */
export function parserVersionFor(fmt) {
  return formatInfo(fmt).parserVersion;
}

/**
 * Whether a file's parse is stale.
 * Two independent reasons: different content OR a newer parser.
 * @param {{hash: string, format: string}} now
 * @param {{hash: string, parserVersion?: number} | null | undefined} prev
 * @returns {boolean}
 */
export function needsReparse(now, prev) {
  if (!prev) return true;
  if (now.hash !== prev.hash) return true;
  return parserVersionFor(now.format) > (prev.parserVersion || 0);
}
