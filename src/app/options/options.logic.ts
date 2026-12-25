// The panel's two jobs: turning options into flags, and editing them.
//
// Both are pure functions over plain objects, so the screen that draws
// the panel owns a cursor and nothing else — and the flags can be
// tested without a terminal, which is where a wrong one would show up
// as "the search ignored what I set".

import type { Field, IndexOptions, Options, SearchOptions } from './options.d';
import { DEFAULT_OPTIONS } from './options.consts';

/**
 * The search, as flags.
 *
 * 🔴 A VALUE EQUAL TO THE DEFAULT SENDS NOTHING. The command owns its
 * defaults; repeating them here would make the panel the place where
 * they quietly diverge.
 */
export function searchFlags(o: SearchOptions): string[] {
  const out: string[] = [];
  if (o.mode !== DEFAULT_OPTIONS.search.mode) out.push('--mode', o.mode);
  if (o.k.trim()) out.push('--k', o.k.trim());
  if (o.minScore.trim()) out.push('--min-score', o.minScore.trim());
  return out;
}

/** `--max-chars` belongs to the block alone: a search has no size limit. */
export function blockFlags(o: SearchOptions): string[] {
  const max = o.maxChars.trim();
  return [...searchFlags(o), ...(max ? ['--max-chars', max] : [])];
}

/**
 * The indexing half, as the flags that SAVE it.
 *
 * 🔴 NOT FLAGS FOR `--index`. These settings belong to the project and
 * are stored in `projects.json`, so the panel writes them through
 * `--settings` and the index run takes them from there — the panel
 * passing them to every run was how a language set once stopped
 * applying the moment somebody indexed from a terminal.
 *
 * ⚠️ EVERY FIELD IS SENT, ALWAYS, including `--no-media`: `--settings`
 * replaces the whole block, and a flag left out would read as "off"
 * rather than "unchanged". `--asr` is what tells the command this is a
 * write and not a read.
 */
export function settingsFlags(o: IndexOptions): string[] {
  return [
    o.media ? '--media' : '--no-media',
    '--asr', o.asr,
    ...(o.lang.trim() ? ['--lang', o.lang.trim()] : []),
  ];
}

// ---------------------------------------------------------------- editing

const bagOf = (options: Options, field: Field): Record<string, unknown> =>
  options[field.group] as unknown as Record<string, unknown>;

/** What the row shows: everything is a string on screen. */
export function valueOf(options: Options, field: Field): string {
  if (field.kind === 'action') return '';
  const value = bagOf(options, field)[field.key];
  if (field.kind === 'toggle') return value ? 'on' : 'off';
  return String(value ?? '');
}

const withValue = (options: Options, field: Field, value: unknown): Options => ({
  ...options,
  [field.group]: { ...bagOf(options, field), [field.key]: value },
});

/**
 * One step along a field: ← and → for a choice, either of them for a
 * toggle. A choice WRAPS, so a list of three never leaves the person
 * pressing a key that does nothing.
 */
export function stepped(options: Options, field: Field, delta: number): Options {
  if (field.kind === 'action') return options;
  if (field.kind === 'toggle') return withValue(options, field, !bagOf(options, field)[field.key]);
  if (field.kind !== 'choice' || !field.choices?.length) return options;
  const list = field.choices;
  const at = list.indexOf(String(bagOf(options, field)[field.key]));
  const next = ((at < 0 ? 0 : at) + delta + list.length) % list.length;
  return withValue(options, field, list[next]);
}

/**
 * What each kind of field will accept as it is being typed.
 *
 * 🔴 PARTIAL VALUES HAVE TO PASS. "0." is not a number and "rus+" is
 * not a language list, but both are on the way to one, so the shapes
 * below describe a PREFIX and not a finished value — a filter that
 * only admitted valid values would make the field impossible to type
 * into. What it does stop is a character that can never be part of
 * one, which is the case that reaches the CLI as NaN.
 */
const ACCEPTS: Record<NonNullable<Field['input']>, RegExp> = {
  int: /^\d*$/,
  ratio: /^(\d*\.?\d*)$/,
  langs: /^[a-z_]*(\+[a-z_]*)*$/,
};

/** Is the FINISHED value one the command can use? Empty always is. */
export function invalid(options: Options, field: Field): boolean {
  if (field.kind !== 'text') return false;
  const text = valueOf(options, field).trim();
  if (!text) return false;
  if (field.input === 'int') return !/^\d+$/.test(text) || Number(text) < 1;
  if (field.input === 'ratio') {
    const n = Number(text);
    return !Number.isFinite(n) || n < 0 || n > 1;
  }
  if (field.input === 'langs') return !/^[a-z_]{3,}(\+[a-z_]{3,})*$/.test(text);
  return false;
}

export function typed(options: Options, field: Field, text: string): Options {
  if (field.kind !== 'text') return options;
  const accepts = field.input ? ACCEPTS[field.input] : null;
  if (accepts && !accepts.test(text)) return options;
  return withValue(options, field, text);
}
