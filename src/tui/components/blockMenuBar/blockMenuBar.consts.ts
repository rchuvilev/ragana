/**
 * 🔴 THE MARKER IS TWO CELLS WIDE WHETHER OR NOT IT IS THERE. An
 * entry that grew a `›` when the cursor arrived would push every entry
 * after it two columns right, so the whole bar would shuffle under the
 * eye reading it on every ←. The inactive marker is a space for that
 * reason, not for symmetry.
 */
export const MARKER = { on: '›', off: ' ' } as const;

/**
 * Cells between two entries.
 *
 * 🔴 ONE, AND IT WAS TWO UNTIL A SEVENTH ENTRY ARRIVED. The bar is
 * one line that may not be truncated — an entry past the right edge
 * is an entry nobody can reach. Seven labels are 58 cells, the marker
 * takes 2 on each and the gaps 1 between: 58 + 14 + 6 = 78, which is
 * inside 80 with two to spare. At a gap of two it was 84 and "Agents"
 * fell off the end of an 80-column terminal.
 */
export const BAR_GAP = 1;

/**
 * 🔴 NO BACKGROUND. It was painted in the picture's own violet for a
 * while and taken out again: a filled band is the heaviest thing a
 * terminal can be asked to repaint — one escape per cell for the
 * whole width — and against the logo it read as a second picture
 * rather than as a menu. The two rules already say where the top
 * level ends; the cursor is a colour and a glyph, like everywhere
 * else on this screen.
 */
