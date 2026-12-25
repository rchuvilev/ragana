/**
 * 🔴 The marker that separates progress from the answer.
 *
 * The CLI prefixes every progress line with \x01 so a caller can tell
 * the two apart on one stream; without the split the progress ended up
 * inside the parsed JSON.
 */
export const PROGRESS_MARK = '\x01';

/**
 * 🔴 The CLI colours its human-facing lines even when it is not writing
 * to a terminal, so "deleted: work" arrives wrapped in \x1b[32m…\x1b[0m
 * and a notice would show the escapes as literal junk. --json and the
 * context block are unaffected — they are not coloured — so the shell
 * strips rather than asking the CLI to change.
 */
export const ANSI = /\x1b\[[0-9;]*m/g;

/**
 * The exit codes that are ANSWERS rather than failures.
 *
 * A subset of the CLI's table (`EXIT` in src/cli/commands.ts), kept
 * here so the state does not import a bun-only module for two numbers —
 * and checked against it by test/app.test.ts, which is what stops the
 * two from drifting.
 */
export const EXIT = {
  /** Nothing matched. */
  notFound: 4,
  /** The index is empty — there was nothing to search. */
  emptyIndex: 3,
} as const;

export const EMPTY_INDEX_MESSAGE = 'the index is empty — run indexing first';
