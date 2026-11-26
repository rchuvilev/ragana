// Extracting a PDF's text layer with no external dependencies.
//
// Why not pdf.js: that is ~1.5 MB which would have to be dragged into
// the WebView and the extension as well, and all for a single
// operation. Here the content streams and the text-showing operators
// are parsed — enough for PDFs with a text layer (contracts,
// statements, manuals), i.e. for most of the documents a person puts
// into the folder.
//
// WHAT THIS CANNOT DO, honestly:
//   - scans and photos: they have no text layer at all, OCR is needed
//   - encrypted PDFs
//   - exotic CID encodings without ToUnicode
// In all those cases an empty/short text comes back, and the caller has
// to notice that — see looksEmpty().

import { inflateSync } from 'node:zlib';

/**
 * Decodes ASCII85 (the /ASCII85Decode filter).
 *
 * 🔴 This filter was NOT accounted for in the first version, and on a
 * real PDF (Flights_AGP-RIX, 51 KB) EXACTLY 0 characters were extracted
 * while six Flate streams decompressed successfully. The diagnosis came
 * from a positive control: two of the streams had a CASCADE filter
 * [/ASCII85Decode /FlateDecode], and inflate failed with 'incorrect
 * header check'. A zero on the output is always a reason to check, not
 * to accept.
 *
 * @param {Buffer} input
 * @returns {Buffer}
 */
function ascii85Decode(input) {
  let s = input.toString('latin1');
  const start = s.indexOf('<~');
  if (start >= 0) s = s.slice(start + 2);
  const end = s.indexOf('~>');
  if (end >= 0) s = s.slice(0, end);
  s = s.replace(/\s/g, '');

  /** @type {number[]} */
  const out = [];
  let tuple = 0;
  let count = 0;
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (ch === 'z' && count === 0) {
      out.push(0, 0, 0, 0);
      continue;
    }
    const code = s.charCodeAt(i) - 33;
    if (code < 0 || code > 84) continue;
    tuple = tuple * 85 + code;
    count++;
    if (count === 5) {
      out.push((tuple >>> 24) & 0xff, (tuple >>> 16) & 0xff, (tuple >>> 8) & 0xff, tuple & 0xff);
      tuple = 0;
      count = 0;
    }
  }
  if (count > 0) {
    for (let i = count; i < 5; i++) tuple = tuple * 85 + 84;
    const bytes = [(tuple >>> 24) & 0xff, (tuple >>> 16) & 0xff, (tuple >>> 8) & 0xff, tuple & 0xff];
    for (let i = 0; i < count - 1; i++) out.push(bytes[i] ?? 0);
  }
  return Buffer.from(out);
}

/**
 * Finds every stream object and decompresses them.
 * @param {Uint8Array} bytes
 * @returns {Array<{header: string, data: string, objNum: number}>}
 */
function extractStreams(bytes) {
  /** @type {Array<{header: string, data: string, objNum: number}>} */
  const out = [];
  const buf = Buffer.from(bytes);
  const latin = buf.toString('latin1');

  let pos = 0;
  while (true) {
    const start = latin.indexOf('stream', pos);
    if (start === -1) break;
    const end = latin.indexOf('endstream', start);
    if (end === -1) break;

    // The object header before stream — we look for the filter
    const headStart = Math.max(0, latin.lastIndexOf('obj', start) - 40);
    const header = latin.slice(headStart, start);

    let dataStart = start + 'stream'.length;
    if (latin[dataStart] === '\r') dataStart++;
    if (latin[dataStart] === '\n') dataStart++;

    // Filters apply as a CASCADE in the order declared:
    // /Filter [ /ASCII85Decode /FlateDecode ] means ascii85 first, then inflate
    /** @type {Buffer} */
    let data = Buffer.from(buf.subarray(dataStart, end));
    try {
      if (/ASCII85Decode/.test(header)) data = ascii85Decode(data);
      if (/FlateDecode/.test(header)) data = inflateSync(data);
      if (!/DCTDecode|JPXDecode|CCITTFaxDecode/.test(header)) {
        const numMatch = /(\d+)\s+\d+\s+obj/.exec(header);
        out.push({
          header,
          data: data.toString('latin1'),
          objNum: numMatch ? Number(numMatch[1]) : -1,
        });
      }
    } catch {
      // a broken, encrypted or non-text stream — a PDF is full of
      // streams we do not care about (fonts, images)
    }

    pos = end + 'endstream'.length;
  }
  return out;
}

/**
 * Removes PDF escaping inside a string literal.
 * @param {string} s
 * @returns {string}
 */
function unescapePdfString(s) {
  return s.replace(/\\(n|r|t|b|f|\(|\)|\\|[0-7]{1,3})/g, (_, code) => {
    switch (code) {
      case 'n': return '\n';
      case 'r': return '\r';
      case 't': return '\t';
      case 'b': return '\b';
      case 'f': return '\f';
      case '(': return '(';
      case ')': return ')';
      case '\\': return '\\';
      default: return String.fromCharCode(parseInt(code, 8));
    }
  });
}

/**
 * Decodes a hex string <...> into text.
 * Most often it is UTF-16BE, which is typical for Cyrillic in a PDF.
 * @param {string} hex
 * @returns {string}
 */
function decodeHexString(hex) {
  const clean = hex.replace(/[^0-9a-fA-F]/g, '');
  const bytes = [];
  for (let i = 0; i + 1 < clean.length; i += 2) {
    bytes.push(parseInt(clean.slice(i, i + 2), 16));
  }
  if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) {
    let out = '';
    for (let i = 2; i + 1 < bytes.length; i += 2) {
      out += String.fromCharCode(((bytes[i] ?? 0) << 8) | (bytes[i + 1] ?? 0));
    }
    return out;
  }
  return bytes.map((b) => String.fromCharCode(b)).join('');
}

/**
 * Pulls the text out of a page's content stream.
 *
 * The operators of interest are Tj, TJ, ' and " — everything that shows
 * text. TJ takes an array in which the numbers are kerning; a large
 * negative shift means a space, so it is restored.
 *
 * @param {string} content
 * @returns {string}
 */
function textFromContent(content) {
  /** @type {string[]} */
  const parts = [];
  // literals (...) and <...> together with the preceding operator
  const re = /(\[(?:[^\]\\]|\\.)*\]|\((?:[^)\\]|\\.)*\)|<[0-9a-fA-F\s]*>)\s*(TJ|Tj|'|")/g;
  let m;
  while ((m = re.exec(content)) !== null) {
    const body = m[1] ?? '';
    const op = m[2];

    if (body.startsWith('[')) {
      // TJ: an array of strings and numbers
      const inner = /(\((?:[^)\\]|\\.)*\)|<[0-9a-fA-F\s]*>|-?[\d.]+)/g;
      let im;
      let piece = '';
      while ((im = inner.exec(body)) !== null) {
        const tok = im[1] ?? '';
        if (tok.startsWith('(')) {
          piece += unescapePdfString(tok.slice(1, -1));
        } else if (tok.startsWith('<')) {
          piece += decodeHexString(tok.slice(1, -1));
        } else {
          const n = parseFloat(tok);
          if (n <= -100) piece += ' '; // a large shift means a space
        }
      }
      parts.push(piece);
    } else if (body.startsWith('(')) {
      parts.push(unescapePdfString(body.slice(1, -1)));
    } else {
      parts.push(decodeHexString(body.slice(1, -1)));
    }

    if (op === "'" || op === '"') parts.push('\n');
  }

  return parts.join('');
}

/**
 * Parses a subset font's ToUnicode map (CMap).
 *
 * 🔴 WITHOUT THIS every non-ASCII character is lost. On a real PDF
 * "Málaga" arrived as "M\200laga": a subset font numbers its glyphs
 * from zero, and the code 0x80 means "á" only according to its own map.
 * Cyrillic in such PDFs would suffer entirely, not by one letter.
 *
 * @param {string} cmap
 * @returns {Map<number, string>}
 */
function parseToUnicode(cmap) {
  /** @type {Map<number, string>} */
  const map = new Map();

  // bfchar: <src> <dst>
  const charBlocks = cmap.match(/beginbfchar([\s\S]*?)endbfchar/g) ?? [];
  for (const block of charBlocks) {
    const re = /<([0-9a-fA-F]+)>\s*<([0-9a-fA-F]+)>/g;
    let m;
    while ((m = re.exec(block)) !== null) {
      const src = parseInt(m[1] ?? '', 16);
      const dst = m[2] ?? '';
      map.set(src, hexToUtf16(dst));
    }
  }

  // bfrange: <lo> <hi> <dstStart>  or  <lo> <hi> [<d1> <d2> ...]
  const rangeBlocks = cmap.match(/beginbfrange([\s\S]*?)endbfrange/g) ?? [];
  for (const block of rangeBlocks) {
    const re = /<([0-9a-fA-F]+)>\s*<([0-9a-fA-F]+)>\s*(?:<([0-9a-fA-F]+)>|\[([\s\S]*?)\])/g;
    let m;
    while ((m = re.exec(block)) !== null) {
      const lo = parseInt(m[1] ?? '', 16);
      const hi = parseInt(m[2] ?? '', 16);
      if (m[3] !== undefined) {
        const base = parseInt(m[3], 16);
        for (let c = lo; c <= hi; c++) {
          map.set(c, String.fromCodePoint(base + (c - lo)));
        }
      } else if (m[4] !== undefined) {
        const items = m[4].match(/<([0-9a-fA-F]+)>/g) ?? [];
        items.forEach((it, i) => {
          map.set(lo + i, hexToUtf16(it.slice(1, -1)));
        });
      }
    }
  }
  return map;
}

/**
 * @param {string} hex
 * @returns {string}
 */
function hexToUtf16(hex) {
  let out = '';
  for (let i = 0; i + 3 < hex.length + 1; i += 4) {
    const code = parseInt(hex.slice(i, i + 4), 16);
    if (!Number.isNaN(code)) out += String.fromCharCode(code);
  }
  return out;
}

/**
 * Applies the ToUnicode map to the extracted text.
 * @param {string} text
 * @param {Map<number, string>} map
 * @returns {string}
 */
function applyCMap(text, map) {
  if (map.size === 0) return text;
  let out = '';
  for (const ch of text) {
    const code = ch.charCodeAt(0);
    const mapped = map.get(code);
    out += mapped !== undefined ? mapped : ch;
  }
  return out;
}

/**
 * Extracts the text from a PDF.
 *
 * @param {Uint8Array} bytes
 * @returns {string}
 */
export function extractPdfText(bytes) {
  const streams = extractStreams(bytes);

  // We collect the ToUnicode maps from every stream that is one. The
  // maps are merged: subset fonts within one document usually do not
  // conflict on codes, and working out the font->stream binding for
  // this would be disproportionate complexity.
  /** @type {Map<number, string>} */
  const cmap = new Map();
  for (const st of streams) {
    if (!/beginbfchar|beginbfrange/.test(st.data)) continue;
    for (const [k, v] of parseToUnicode(st.data)) {
      if (!cmap.has(k)) cmap.set(k, v);
    }
  }

  /** @type {string[]} */
  const pages = [];
  for (const st of streams) {
    if (!/\b(Tj|TJ)\b/.test(st.data)) continue; // not a text stream
    const t = applyCMap(textFromContent(st.data), cmap);
    if (t.trim().length > 0) pages.push(t);
  }
  return pages
    .join('\n\n')
    .replace(/\r\n?/g, '\n')
    .replace(/[ \t]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/**
 * A sign that there is no text layer and OCR is needed.
 *
 * A separate function, because "an empty result" has to be an EXPLICIT
 * decision by the caller rather than a silently indexed empty
 * document.
 *
 * @param {string} text
 * @param {number} [minChars]
 * @returns {boolean}
 */
export function looksEmpty(text, minChars = 40) {
  return text.trim().length < minChars;
}
