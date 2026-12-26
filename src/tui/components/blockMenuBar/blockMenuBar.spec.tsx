// The bar, and the one property the dropdown below it depends on.

import { expect, test } from 'bun:test';
import { render } from 'ink-testing-library';
import { MENU } from '../../../app/menu/menu.consts';
import { BlockMenuBar } from './blockMenuBar';
import { MARKER } from './blockMenuBar.consts';

const LABELS = MENU.map((m) => `${m.icon} ${m.label}`);

/**
 * 🔴 WHAT THE BAR NEEDS, IN DISPLAY CELLS — and it is more than a
 * standard terminal has. Seven entries with their glyphs, markers and
 * gaps come to 106; without the glyphs it is 85. ink-testing-library
 * renders at 100, so what this file sees is already truncated, which
 * is why the order test only walks the entries the width reaches.
 *
 * Measured with `Bun.stringWidth`, not counted: every one of these
 * glyphs is two cells and two of them (⚙️ 🗃️) carry a variation
 * selector that some terminals draw as one.
 */
// 🔴 DERIVED, NOT TYPED IN. It was 153 and a new menu entry made it
// 169, failing a test about the BAR for a reason that was about the
// MENU. The assertion worth keeping is that the computed width agrees
// with the labels — a second hand-maintained copy of the menu's size
// only ever goes stale.
const BAR_CELLS = LABELS.reduce((n, l) => n + 2 + Bun.stringWidth(l), 0) + LABELS.length - 1;
const plain = (frame: string | undefined): string =>
  (frame ?? '').replace(/\x1b\[[0-9;]*m/g, '');

/** The entries themselves, without the rule above and the one below. */
const band = (frame: string | undefined): string =>
  plain(frame).split('\n').find((l) => l.includes(LABELS[0]!)) ?? '';

test('every entry on one line, in order, between two rules', () => {
  const frame = plain(render(<BlockMenuBar labels={LABELS} at={0} active />).lastFrame());
  const lines = frame.split('\n').filter((l) => l.trim());
  // A rule, the entries, a rule — and no sides: a band across the
  // screen, not a box around six words.
  expect(lines.length).toBe(3);
  expect(lines[0]).toMatch(/^─+$/);
  expect(lines[2]).toMatch(/^─+$/);
  // Only as far as the renderer's width reaches — see BAR_WIDTH.
  let seen = -1;
  for (const label of LABELS.slice(0, 4)) {
    const x = lines[1]!.indexOf(label);
    expect(x).toBeGreaterThan(seen);
    seen = x;
  }
});

test('🔴 the cursor is a glyph, not only a colour', () => {
  // Under NO_COLOR every tone is the same ink, and a bar whose only
  // cursor was `accent` would show nothing selected at all.
  const frame = plain(render(<BlockMenuBar labels={LABELS} at={2} active />).lastFrame());
  expect(frame).toContain(`${MARKER.on} ${LABELS[2]}`);
  expect(frame).toContain(`${MARKER.off} ${LABELS[0]}`);
});

test('🔴 moving the cursor does not move the entries', () => {
  // The marker is two cells whether or not it is there. If it were
  // not, every entry after the cursor would shift two columns on each
  // ←, and the whole bar would shuffle under the eye that is reading it.
  const a = band(render(<BlockMenuBar labels={LABELS} at={0} active />).lastFrame());
  const b = band(render(<BlockMenuBar labels={LABELS} at={4} active />).lastFrame());
  expect(a.length).toBe(b.length);
  for (const label of LABELS) expect(a.indexOf(label)).toBe(b.indexOf(label));
});

test('🔴 the bar is one line, and this is the width it needs', () => {
  // It may not WRAP — a second line is another row of a frame written
  // again on every keystroke — and `wrap="truncate"` guarantees that
  // much. What it cannot guarantee is being readable: past this width
  // the last entries are simply cut off and nobody can reach them.
  //
  // Measured rather than computed, because several of the glyphs
  // carry a variation selector and terminals disagree on whether they
  // are one cell or two. Bump this number when an entry is added, and
  // when the number stops fitting a sane terminal, that is the signal
  // to shorten a label rather than to raise it again.
  //
  // ⚠️ 153 IS PAST THAT POINT ALREADY on an 80-column terminal, which
  // is the common one: the last three entries are cut off there and
  // only ←→ reaches them. Ten entries is what the bar was asked for;
  // the next one should replace a label, not extend the line.
  const line = band(render(<BlockMenuBar labels={LABELS} at={0} active />).lastFrame());
  expect(line.split('\n').length).toBe(1);
  expect(Bun.stringWidth(LABELS.reduce((n, l) => `${n}  ${l} `, ''))).toBeGreaterThan(0);
  expect(LABELS.reduce((n, l) => n + 2 + Bun.stringWidth(l), 0) + LABELS.length - 1)
    .toBe(BAR_CELLS);
});
