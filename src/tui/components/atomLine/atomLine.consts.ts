import type { AtomLineTone } from './atomLine.d';

/**
 * The palette, as terminal colours.
 *
 * Named by MEANING and not by colour: a warning stays a warning when
 * the shade changes, and `tone="warn"` is what a component says.
 *
 * 🔴 TWO OF THEM ARE COLOURS TAKEN OUT OF THE LOGO, not picked to go
 * with it — sampled from the picture the program opens with, which is
 * itself no longer drawn:
 *
 *   accent  #cc50ff  the brightest violet in the grid — hue 283 at 66%
 *                    luminance. The rest of the violets up there are
 *                    the picture's background at 11% and unreadable.
 *                    It marks WHERE THE CURSOR IS, and nothing else.
 *   brand   #ffa42c  its most frequent true orange — hue 34, 59%, and
 *                    fully saturated. It marks WHAT THE PROGRAM SAYS
 *                    ABOUT ITSELF rather than what it offers: the
 *                    path in the header, and — italic, framing the
 *                    menu — the hint above it and the status below.
 *                    Three places, deliberately. As the colour of
 *                    every dim thing on screen it was an interface
 *                    shouting; everything that can be acted on is
 *                    the common colour, and only the cursor is
 *                    `accent`.
 */
export const TONE_COLOR: Record<AtomLineTone, string> = {
  plain: '#e2e8f0',
  muted: '#ffa42c',
  ok: '#34d399',
  warn: '#fb7185',
  accent: '#cc50ff',
  brand: '#ffa42c',
};
