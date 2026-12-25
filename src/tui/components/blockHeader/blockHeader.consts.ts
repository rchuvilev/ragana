/**
 * The light variant of the logo: three glyphs instead of 512 coloured
 * cells.
 *
 * 🔴 THIS ONE IS IN THE LIVE FRAME, the picture is not. Ink redraws the
 * frame on every keystroke, so what lives there has to be cheap — the
 * half-block banner is sixteen rows of per-cell colour and is printed
 * ONCE, through <Static>, into the terminal's scrollback. It scrolls
 * away as answers pile up; these three lines are what stays, which is
 * why the name belongs here and not only up there.
 *
 * ⚠️ Emoji width is a terminal's own business: 🖥️ carries a variation
 * selector and some terminals draw it one cell wide, some two. The
 * glyph column is a fixed-width box so the text after it still lines
 * up when that happens — and on a terminal that repaints slowly the
 * column is dropped entirely (see src/tui/terminal.ts), because a
 * Swing renderer reaches for a fallback font on every repaint.
 */
export const ICON = {
  name: '🧙‍♀️',
  docs: '📁',
  offline: '🖥️',
} as const;

/** Wide enough for a two-cell emoji plus the space after it. */
export const ICON_WIDTH = 4;

/**
 * What the program is, in three lines — and it is said ONCE.
 *
 * 🔴 IT USED TO BE SAID TWICE: beside the picture in the scrollback,
 * and again here in the live frame. The picture now prints as pixels
 * and nothing else, and this is its caption — which is also the line
 * that changes, because the first one carries the path. A caption
 * printed once into the scrollback cannot carry anything.
 */
/**
 * 🔴 THE NAME IS TWO WORDS PRINTED AS ONE: `RAG` + `ana`. The first
 * three letters are what the program IS — retrieval-augmented
 * generation — so they are set apart (italic) while the whole name
 * stays one bold word. Two segments, no space between them: the line
 * has to read as `RAGana` to anything that strips the styling.
 */
export const TITLE_RAG = 'RAG';
export const TITLE_ANA = 'ana';

/** The name as plain text — what a test looks for in a frame. */
export const TITLE = TITLE_RAG + TITLE_ANA;
