import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  sniff, extOf, detect, looksLikeText, formatInfo,
  isSupported, parserVersionFor, needsReparse, KIND,
} from '../core/formats.mjs';

/** @param {number[]} b */
const bytes = (...b) => new Uint8Array(b);
const PDF = bytes(0x25, 0x50, 0x44, 0x46, 0x2d, 0x31);
const JPEG = bytes(0xff, 0xd8, 0xff, 0xe0, 0, 0);
const PNG = bytes(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a);
/** @param {string} s */
const utf8 = (s) => new TextEncoder().encode(s);

test('sniff recognises the main signatures', () => {
  assert.equal(sniff(PDF), 'pdf');
  assert.equal(sniff(JPEG), 'jpeg');
  assert.equal(sniff(PNG), 'png');
  assert.equal(sniff(utf8('просто текст')), null, 'text has no signature');
});

test('sniff with a non-zero offset (webp/heic)', () => {
  const webp = new Uint8Array(16);
  webp.set(utf8('RIFF'), 0);
  webp.set(utf8('WEBP'), 8);
  assert.equal(sniff(webp), 'webp');
  const heic = new Uint8Array(16);
  heic.set(utf8('ftyp'), 4);
  assert.equal(sniff(heic), 'heic');
});

test('sniff does not read past the end of a short buffer', () => {
  assert.doesNotThrow(() => sniff(bytes(0x25)));
  assert.equal(sniff(bytes(0x25)), null);
  assert.equal(sniff(new Uint8Array(0)), null);
});

test('extOf', () => {
  assert.equal(extOf('a/b/doc.PDF'), 'pdf');
  assert.equal(extOf('скан.jpeg'), 'jpeg');
  assert.equal(extOf('noext'), '');
  assert.equal(extOf('.hidden'), '', 'a leading dot is not an extension');
  assert.equal(extOf('a.tar.gz'), 'gz');
});

test('content OUTWEIGHS the extension', () => {
  // the main scenario: a PDF sent as a .txt
  assert.equal(detect('письмо.txt', PDF), 'pdf');
  assert.equal(detect('скан.pdf', JPEG), 'jpeg');
});

test('a file with no extension is recognised by content', () => {
  // Android SAF often hands over `document(1)` with no extension
  assert.equal(detect('document(1)', PDF), 'pdf');
  assert.equal(detect('document(1)', utf8('привет мир')), 'text');
});

test('the extension is used when there are no bytes', () => {
  assert.equal(detect('a.pdf', null), 'pdf');
  assert.equal(detect('a.md', null), 'text');
  assert.equal(detect('a.xyz', null), 'unknown');
});

test('looksLikeText: Cyrillic in UTF-8 is text, a binary is not', () => {
  assert.equal(looksLikeText(utf8('Привет, мир! Это текст.')), true);
  assert.equal(looksLikeText(bytes(0, 1, 2, 3)), false, 'a zero byte');
  assert.equal(looksLikeText(new Uint8Array(0)), true, 'an empty file');
  const noisy = new Uint8Array(100).fill(7); // control characters
  assert.equal(looksLikeText(noisy), false);
});

test('classification by kind', () => {
  assert.equal(formatInfo('text').kind, KIND.text);
  assert.equal(formatInfo('pdf').kind, KIND.pdf);
  assert.equal(formatInfo('jpeg').kind, KIND.image);
  assert.equal(formatInfo('jpeg').ocr, true, 'an image requires OCR');
  assert.equal(formatInfo('pdf').ocr, 'fallback', 'a PDF needs OCR only when there is no text');
  assert.equal(formatInfo('something').kind, KIND.unknown, 'an unknown format is safe');
});

test('isSupported', () => {
  assert.equal(isSupported('text'), true);
  assert.equal(isSupported('pdf'), true);
  assert.equal(isSupported('zip'), false);
  assert.equal(isSupported('unknown'), false);
});

test('needsReparse: no previous record -> reparse', () => {
  assert.equal(needsReparse({ hash: 'H', format: 'pdf' }, null), true);
});

test('needsReparse: a different hash -> reparse', () => {
  assert.equal(
    needsReparse({ hash: 'H2', format: 'pdf' },
                 { hash: 'H1', parserVersion: 1 }), true);
});

test('🔴 needsReparse: A NEWER PARSER with the same hash -> reparse', () => {
  // This is exactly why parserVersion exists: the file's content did
  // not change, so the hash is the same and the diff would say "no
  // work". The index would stay built by the old parser forever.
  /** @type {{hash: string, parserVersion: number}} */
  const prev = { hash: 'H', parserVersion: 0 };
  assert.equal(parserVersionFor('pdf'), 1);
  assert.equal(needsReparse({ hash: 'H', format: 'pdf' }, prev), true);
});

test('needsReparse: everything matches -> do NOT reparse', () => {
  const prev = { hash: 'H', parserVersion: parserVersionFor('pdf') };
  assert.equal(needsReparse({ hash: 'H', format: 'pdf' }, prev), false);
});

test('🔴 the core knows audio and video (a divergence from the platform)', () => {
  // These formats used to live ONLY in src/extract.ts, and the web
  // version classified mp3 as 'unknown' — instead of a clear
  // "transcription is available in the desktop version" the user saw
  // "format not supported". There has to be ONE format table, not two.
  assert.equal(detect('запись.mp3', null), 'audio');
  assert.equal(detect('лекция.mp4', null), 'video');
  assert.equal(formatInfo('audio').kind, KIND.audio);
  assert.equal(formatInfo('video').kind, KIND.video);
  assert.equal(isSupported('audio'), true);
  assert.equal(isSupported('video'), true);
});
