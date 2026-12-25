import { test, expect } from 'bun:test';
import {
  scriptProfile, isMostlyLatin, tesseractLangs, florenceDecision,
} from '../src/cli/lang.ts';

test('the script profile: Cyrillic', () => {
  const p = scriptProfile('Франшиза составляет триста евро за случай');
  expect(p.cyrillic).toBeGreaterThan(0.95);
  expect(p.latin).toBe(0);
});

test('the script profile: Latin', () => {
  const p = scriptProfile('Deductible is three hundred euro per claim');
  expect(p.latin).toBeGreaterThan(0.95);
  expect(p.cyrillic).toBe(0);
});

test('🔴 digits and punctuation do NOT distort the profile', () => {
  // A table has more digits than letters; counting them would detect the
  // language wrongly on any financial document.
  const p = scriptProfile('115:20 20:50 4h 30m — 143 €, 322 €');
  expect(p.letters).toBeLessThan(6);
  const p2 = scriptProfile('Франшиза 300 300 300 300 евро 2026-11-25');
  expect(p2.cyrillic).toBeGreaterThan(0.95);
});

test('mixed text gives both shares', () => {
  const p = scriptProfile('Франшиза deductible составляет');
  expect(p.cyrillic).toBeGreaterThan(0.3);
  expect(p.latin).toBeGreaterThan(0.2);
});

test('empty text does not break it', () => {
  const p = scriptProfile('');
  expect(p.letters).toBe(0);
  expect(p.cyrillic).toBe(0);
  expect(scriptProfile('123 456 !!!').letters).toBe(0);
});

test('isMostlyLatin: English yes, Russian no', () => {
  expect(isMostlyLatin('Deductible is three hundred euro per every claim')).toBe(true);
  expect(isMostlyLatin('Франшиза составляет триста евро за каждый случай')).toBe(false);
});

test('🔴 a stray Cyrillic character does not cancel Latin', () => {
  // The threshold is 0.85 and not 1.0: names and quotations occur in any text
  const text = 'The document mentions Франшиза as a technical term here and there';
  expect(isMostlyLatin(text)).toBe(true);
});

test('🔴 a short scrap means a refusal, not a guess', () => {
  // Detecting a language from two words is pointless, an error costs more than a refusal
  expect(isMostlyLatin('OK yes')).toBe(false);
  expect(isMostlyLatin('Hello')).toBe(false);
});

test('choosing tesseract languages by alphabet', () => {
  expect(tesseractLangs('Франшиза составляет триста евро за случай')).toBe('rus');
  expect(tesseractLangs('Deductible is three hundred euro per claim')).toBe('eng');
  const mixed = tesseractLangs('Франшиза deductible составляет euro полис claim');
  expect(mixed).toContain('rus');
  expect(mixed).toContain('eng');
});

test('with no hint — the fallback set', () => {
  // Handing tesseract all 66 languages is not an option: it slows things
  // down and hurts accuracy by substituting similar-looking letters.
  expect(tesseractLangs('')).toBe('rus+eng');
  expect(tesseractLangs('123')).toBe('rus+eng');
  expect(tesseractLangs('abc', 'deu')).toBe('deu');
});

test('🟢 Florence-2 is NOT called when tesseract found something', () => {
  // Главное решение, основанное на замере: Florence-2 ошибается даже на
  // английском («Deductible» -> «Deutscible») и отстаёт в 140 раз.
  expect(florenceDecision('Франшиза составляет 300 евро')).toBe('skip');
  expect(florenceDecision('Deductible is 300 euro')).toBe('skip');
});

test('🟢 Florence-2 is called for a DESCRIPTION on an empty result', () => {
  // Это его единственная ниша: картинка без текста, где tesseract
  // возвращает пустоту, а файл иначе молча выпал бы из индекса.
  expect(florenceDecision('')).toBe('caption');
  expect(florenceDecision('   \n  ')).toBe('caption');
  expect(florenceDecision('ab')).toBe('caption');
});
