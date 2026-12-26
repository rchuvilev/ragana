// The panel, as flags — which is the only thing about it the CLI sees.
//
// 🔴 THE FIRST TEST IS THE WHOLE POINT. A panel is a second place where
// defaults can live, and the way it stops being one is that untouched
// options produce NO flags: the command keeps deciding, and the day it
// decides differently nothing here has to be edited.

import { expect, test } from 'bun:test';
import { DEFAULT_OPTIONS, FIELDS } from '../src/app/options/options.consts.ts';
import {
  blockFlags, invalid, searchFlags, settingsFlags, stepped, typed, valueOf,
} from '../src/app/options/options.logic.ts';
import type { Field } from '../src/app/options/options.d.ts';

const find = (key: string): Field => FIELDS.find((f) => f.key === key)!;

test('🔴 untouched SEARCH options send nothing at all', () => {
  // The indexing half is not in this rule and cannot be: it is SAVED,
  // so every field is written every time — see settingsFlags.
  expect(searchFlags(DEFAULT_OPTIONS.search)).toEqual([]);
  expect(blockFlags(DEFAULT_OPTIONS.search)).toEqual([]);
});

test('every search option becomes its own flag', () => {
  // `mode` was here and is gone: one search mode, so there is nothing
  // to pass. See test/hybrid-only.test.ts.
  expect(searchFlags({ ...DEFAULT_OPTIONS.search, k: '3' })).toEqual(['--k', '3']);
  expect(searchFlags({ ...DEFAULT_OPTIONS.search, minScore: '0.8' }))
    .toEqual(['--min-score', '0.8']);
});

test('--max-chars belongs to the block and not to the search', () => {
  const options = { ...DEFAULT_OPTIONS.search, maxChars: '1500' };
  expect(searchFlags(options)).toEqual([]);
  expect(blockFlags(options)).toEqual(['--max-chars', '1500']);
});

test('🔴 the indexing half sends EVERY field, off included', () => {
  // `--settings` replaces the whole stored block, so a flag left out
  // would read as "off" rather than "unchanged" — and `--asr` is what
  // tells the command this is a write and not a read.
  expect(settingsFlags(DEFAULT_OPTIONS.index)).toEqual(['--media', '--asr', 'base']);
  expect(settingsFlags({ ...DEFAULT_OPTIONS.index, media: false }))
    .toEqual(['--no-media', '--asr', 'base']);
  expect(settingsFlags({ ...DEFAULT_OPTIONS.index, lang: ' rus+deu ' }))
    .toEqual(['--media', '--asr', 'base', '--lang', 'rus+deu']);
});

test('a choice wraps in both directions, a toggle flips', () => {
  // Demonstrated on `asr`, the choice field that remains: tiny ->
  // base -> small -> tiny. The wrap-around is what is under test, not
  // the particular field.
  // The default is `base`, the middle of tiny -> base -> small.
  const asr = find('asr');
  let o = stepped(DEFAULT_OPTIONS, asr, +1);
  expect(valueOf(o, asr)).toBe('small');
  o = stepped(stepped(o, asr, +1), asr, +1);
  expect(valueOf(o, asr)).toBe('base');             // three choices, all the way round
  expect(valueOf(stepped(DEFAULT_OPTIONS, asr, -1), asr)).toBe('tiny');

  const media = find('media');
  expect(valueOf(DEFAULT_OPTIONS, media)).toBe('on');
  expect(valueOf(stepped(DEFAULT_OPTIONS, media, +1), media)).toBe('off');
});

test('the reset row edits nothing itself', () => {
  // It is a button in a list of fields: the arrows must slide past it
  // rather than write a key that does not exist.
  const reset = find('reset');
  expect(stepped(DEFAULT_OPTIONS, reset, +1)).toBe(DEFAULT_OPTIONS);
  expect(valueOf(DEFAULT_OPTIONS, reset)).toBe('');
});

test('a text field takes what was typed, and only a text field', () => {
  const k = find('k');
  expect(valueOf(typed(DEFAULT_OPTIONS, k, '7'), k)).toBe('7');
  const asr = find('asr');
  expect(typed(DEFAULT_OPTIONS, asr, 'nonsense')).toEqual(DEFAULT_OPTIONS);
});

test('🔴 a field takes only characters its value can be made of', () => {
  // `--k abc` reaches the CLI as NaN, where Number(flags.k ?? 5) makes
  // `k` NaN and the search answers nothing with no explanation. The
  // letter never arrives instead.
  const k = find('k');
  expect(valueOf(typed(DEFAULT_OPTIONS, k, 'abc'), k)).toBe('');
  expect(valueOf(typed(DEFAULT_OPTIONS, k, '1.5'), k)).toBe('');
  const score = find('minScore');
  expect(valueOf(typed(DEFAULT_OPTIONS, score, '0.8'), score)).toBe('0.8');
  expect(valueOf(typed(DEFAULT_OPTIONS, score, '0,8'), score)).toBe('');
  const lang = find('lang');
  expect(valueOf(typed(DEFAULT_OPTIONS, lang, 'rus+deu'), lang)).toBe('rus+deu');
  expect(valueOf(typed(DEFAULT_OPTIONS, lang, 'RUS 1'), lang)).toBe('');
});

test('🔴 a HALF-TYPED value is accepted, and marked instead', () => {
  // "0." is not a number and "rus+" is not a language list, but both
  // are on the way to one: a filter that only admitted finished values
  // would make the field impossible to type into. The range is
  // answered in colour, not by refusing the key.
  const score = find('minScore');
  const half = typed(DEFAULT_OPTIONS, score, '0.');
  expect(valueOf(half, score)).toBe('0.');
  const lang = find('lang');
  expect(valueOf(typed(DEFAULT_OPTIONS, lang, 'rus+'), lang)).toBe('rus+');
});

test('🔴 out of range is marked, empty never is', () => {
  const score = find('minScore');
  const k = find('k');
  expect(invalid(DEFAULT_OPTIONS, score)).toBe(false);          // empty
  expect(invalid(typed(DEFAULT_OPTIONS, score, '0.8'), score)).toBe(false);
  expect(invalid(typed(DEFAULT_OPTIONS, score, '2'), score)).toBe(true);
  // "0." is half-typed but the command reads it as 0, which IS a
  // usable floor — so it is not marked. A lone dot is not a number
  // at all and is.
  expect(invalid(typed(DEFAULT_OPTIONS, score, '0.'), score)).toBe(false);
  expect(invalid(typed(DEFAULT_OPTIONS, score, '.'), score)).toBe(true);
  expect(invalid(typed(DEFAULT_OPTIONS, k, '0'), k)).toBe(true);   // k of zero is no search
  expect(invalid(typed(DEFAULT_OPTIONS, k, '5'), k)).toBe(false);
  const lang = find('lang');
  expect(invalid(typed(DEFAULT_OPTIONS, lang, 'rus+'), lang)).toBe(true);
  expect(invalid(typed(DEFAULT_OPTIONS, lang, 'rus+deu'), lang)).toBe(false);
});

test('every field points at an option that exists', () => {
  // A typo in the table would render an empty row and edit nothing.
  for (const f of FIELDS.filter((x) => x.kind !== 'action')) {
    const bag = DEFAULT_OPTIONS[f.group] as unknown as Record<string, unknown>;
    expect(Object.hasOwn(bag, f.key)).toBe(true);
  }
});
