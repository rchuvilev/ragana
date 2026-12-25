// Terminal colours.
//
// Extracted from main.ts, the old TUI and scripts/common.ts, where the same
// set had been copied three times: a palette that drifted between the
// command and the interface would read as random inconsistency.
//
// ANSI codes rather than a library: this is ten lines, and pulling a
// dependency into the binary for them would be pointless.

const wrap = (code: string) => (s: string): string => `\x1b[${code}m${s}\x1b[0m`;

export const C = {
  /** Bold — headings and key values. */
  b: wrap('1'),
  /** Dim — secondary things: paths, timings, hints. */
  dim: wrap('2'),
  /** Inverse — menu keys. */
  inv: wrap('7'),
  g: wrap('32'),
  y: wrap('33'),
  r: wrap('31'),
  c: wrap('36'),
};

/** Turns colouring off: needed when writing to a file or a pipe. */
export function plain(): typeof C {
  const asis = (s: string): string => s;
  return { b: asis, dim: asis, inv: asis, g: asis, y: asis, r: asis, c: asis };
}

/**
 * Palette chosen by environment.
 *
 * Outside a TTY the escape sequences would turn the output into
 * garbage — especially for --json, which has to parse.
 */
export function colors(force?: boolean): typeof C {
  if (force === true) return C;
  if (force === false) return plain();
  return process.stdout.isTTY === true ? C : plain();
}
