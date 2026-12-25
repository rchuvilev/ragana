// Detecting a text's language by its alphabet.
//
// THIS FILE RUNS BOTH IN THE BROWSER AND IN BUN: not a single platform
// call. Types are given through JSDoc, so tsc --checkJs checks it along
// with the rest of the core, while the browser loads it as it is, with
// no build. src/lang.ts is a thin wrapper that re-exports this module.
//
// WHY: Florence-2 was trained on English corpora and produces
// unreadable output on Cyrillic. MEASURED on one and the same image:
//   tesseract  "Франшиза составляет 300 евро"        0.6 s
//   Florence-2 "ОРОчНИЯЯ СОспостивел ЗО ЕРо"        91.7 s
// And even in English it errs: "Deductible is 300 euro per claim"
// turned into "Deutscible is 30 euro per chaim" in 86 s, while
// tesseract got it exactly right.
//
// Conclusion: Florence-2 is NOT suitable as an OCR for any language.
// Its only real niche is DESCRIBING images without text, where
// tesseract returns nothing (verified: an image with shapes -> "a blue
// circle on the left, a red rectangle on the right").
//
// Language detection is needed not to choose the OCR but to choose
// tesseract's LANGUAGES: handing it all 66 at once is not an option —
// it slows recognition down several times over and hurts accuracy.

/**
 * @typedef {object} ScriptProfile
 * @property {number} cyrillic
 * @property {number} latin
 * @property {number} cjk
 * @property {number} arabic
 * @property {number} other
 * @property {number} letters how many letters were counted in total
 */

/**
 * Counts the shares of the scripts. Non-letter characters (digits,
 * punctuation, spaces) are ignored: a table has more digits than
 * letters, and they would distort the picture.
 */
/**
 * @param {string} text
 * @returns {ScriptProfile}
 */
export function scriptProfile(text) {
  let cyr = 0, lat = 0, cjk = 0, ara = 0, oth = 0;
  for (const ch of text) {
    const c = ch.codePointAt(0) ?? 0;
    // Skip everything that is not a letter
    if (!/\p{L}/u.test(ch)) continue;
    if ((c >= 0x0400 && c <= 0x04ff) || (c >= 0x0500 && c <= 0x052f)) cyr++;
    else if ((c >= 0x41 && c <= 0x5a) || (c >= 0x61 && c <= 0x7a)
             || (c >= 0xc0 && c <= 0x24f)) lat++;
    else if ((c >= 0x4e00 && c <= 0x9fff) || (c >= 0x3040 && c <= 0x30ff)
             || (c >= 0xac00 && c <= 0xd7af)) cjk++;
    else if (c >= 0x0600 && c <= 0x06ff) ara++;
    else oth++;
  }
  const letters = cyr + lat + cjk + ara + oth;
  if (letters === 0) {
    return { cyrillic: 0, latin: 0, cjk: 0, arabic: 0, other: 0, letters: 0 };
  }
  return {
    cyrillic: cyr / letters,
    latin: lat / letters,
    cjk: cjk / letters,
    arabic: ara / letters,
    other: oth / letters,
    letters,
  };
}

/**
 * Predominantly Latin?
 *
 * The threshold is 0.85 and not 1.0: English text contains the odd
 * Cyrillic character (names, quotations), and a strict equality would
 * reject perfectly normal documents.
 *
 * With fewer than 20 letters the answer is negative: detecting a
 * language from a scrap of a couple of words is pointless, and a
 * mistake here costs more than a refusal.
 */
/**
 * @param {string} text
 * @returns {boolean}
 */
export function isMostlyLatin(text) {
  const p = scriptProfile(text);
  if (p.letters < 20) return false;
  return p.latin >= 0.85;
}

/**
 * tesseract languages from the script profile.
 *
 * Handing tesseract all 66 languages is not an option: every added
 * language slows recognition down and raises the chance of wrongly
 * substituting similar-looking letters. So we choose by alphabet —
 * that is cheap and more reliable than guessing the exact language.
 *
 * @param hint a hint text (file name, neighbouring documents) or ''
 * @param fallback what to use when there is no hint
 */
/**
 * @param {string} hint
 * @param {string} [fallback]
 * @returns {string}
 */
export function tesseractLangs(hint, fallback = 'rus+eng') {
  const p = scriptProfile(hint);
  if (p.letters < 10) return fallback;

  // 🔴 THE DOMINANT script takes the whole set for itself.
  //
  // A 0.15 threshold per alphabet does not work: tesseract with the
  // rus+eng set replaces Latin with similar-looking Cyrillic, and its
  // own output then looks "bilingual". Measured: "Deductible is 300
  // euro per claim" was recognised as "Deductible 15 300 еиго рег
  // claim" — 32% Cyrillic when there is NONE AT ALL in the image.
  // Narrowing by such a profile would keep rus+eng and cement the
  // error.
  //
  // Hence: when one alphabet takes 60% or more, we pick only it. Mixed
  // sets remain for genuinely bilingual texts.
  /** @type {Array<[number, string]>} */
  const scripts = [
    [p.cyrillic, 'rus'],
    [p.latin, 'eng'],
    [p.cjk, 'chi_sim'],
    [p.arabic, 'ara'],
  ];
  scripts.sort((a, b) => b[0] - a[0]);
  const top = scripts[0];
  if (!top) return fallback;
  if (top[0] >= 0.6) return top[1];

  const langs = scripts.filter(([share]) => share > 0.15).map(([, l]) => l);
  return langs.length > 0 ? langs.join('+') : fallback;
}

/**
 * Whether Florence-2 is worth calling for this image.
 *
 * The decision is made FROM TESSERACT'S RESULT and not from the
 * source's language: the image's language is unknown in advance, while
 * an empty recognition result is an exact sign that there is no text on
 * it.
 *
 * @param {string} ocrText what tesseract returned
 * @returns {'skip' | 'caption'} a description; OCR through Florence-2
 *          is not needed
 */
export function florenceDecision(ocrText) {
  // When tesseract found something, Florence-2 will not improve it but
  // spoil it: it was measured erring even on pure English.
  return ocrText.trim().length >= 10 ? 'skip' : 'caption';
}
