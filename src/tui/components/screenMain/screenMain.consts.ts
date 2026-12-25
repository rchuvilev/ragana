import { MENU } from '../../../app/menu/menu.consts';

/**
 * The keys, in one place, next to the line that names them.
 *
 * 🔴 CONTROL CHORDS AND NOT FUNCTION KEYS: ink does not decode an F
 * key — it arrives as an escape sequence that reads as Esc plus
 * letters, so F5 would have CANCELLED a run instead of starting one.
 * Ctrl+B and Ctrl+A are avoided too: they are the tmux and screen
 * prefixes and never reach us inside one.
 *
 * A key that is not in HELP does not exist as far as anyone can tell,
 * so the two are written together.
 */
export const KEYS = {
  block: 'g',
  index: 'r',
  options: 'o',
  // 🔴 Ctrl+S REACHES A RAW-MODE APP. It is XOFF to a cooked
  // terminal — the key that freezes output — but `setRawMode(true)`
  // clears IXON, so it arrives as 0x13 like any other chord.
  // Verified in a pty before it was bound to anything.
  search: 's',
} as const;

/**
 * 🔴 ONE LINE, AND SHORT ENOUGH FOR 80 COLUMNS. Ink rewrites the whole
 * frame on every keystroke, so each line it holds is paid for again at
 * every key — and a line that wraps is two.
 */
export const HELP =
  '←→ menu · ↑↓ item · Enter run · Esc back · Ctrl+S search · Ctrl+R index · Ctrl+C exit';

/**
 * 🔴 WHILE A COMMAND RUNS, ESC IS THE ONLY KEY, and the help line has
 * to say so. An index can take forty minutes; a menu that still
 * answered the arrows would be a menu whose Enter does nothing,
 * because `act()` refuses a second command — which reads as the
 * program having frozen rather than as it being busy.
 */
export const BUSY_HELP = 'Esc cancels — nothing else until this finishes';

/** Shown if a command starts before it has said what it is doing. */
export const WORKING = 'working…';

/**
 * 🔴 THE MENU LIST IS ALWAYS THIS TALL, whatever is in it. The entries
 * have one, three and three items, and a box that shrank to fit moved
 * the help line — and everything below it — by two rows on every ←.
 * A frame that jumps as the cursor walks reads as a redraw bug, and on
 * a slow terminal it IS one: ink rewrites the rows that changed, and
 * every row below a height change has changed.
 *
 * Derived from the table, so an entry with a fourth item makes room
 * for itself. A solo entry draws nothing and still reserves the rows.
 */
export const MENU_ROWS = Math.max(...MENU.map((type) => type.items.length));

/**
 * 🔴 EVERY LEVEL IS THIS TALL, and that is what stops the frame
 * moving. Level 0 is two rules, the bar, a blank line either side of
 * the list and the list itself; level 1 is one list, and while a
 * command runs it is one line of status. Three different things in
 * one place, and if they were three different heights the help line,
 * the footer and everything else below would step up and down as the
 * cursor walked — which on a terminal that repaints the whole frame
 * is not just ugly, it is the repaint.
 */
export const MENU_BLOCK_ROWS = MENU_ROWS + 5;

/**
 * 🔴 `paneRows` AND `FRAME_CHROME` ARE GONE, AND WITH THEM THE ONE
 * EXCEPTION TO THE HEIGHT. The flag index used to fill whatever the
 * terminal had left, on the argument that a REFERENCE is read rather
 * than walked. What that bought was the one bar entry whose level was
 * a different height from every other: arriving at it pushed the help
 * line and the footer ten rows down, leaving it pulled them back, and
 * a frame that moves as the cursor walks is exactly the redraw this
 * interface was reported for. It is windowed to `MENU_ROWS` now and
 * scrolls, like the searches and the links — the window start is
 * derived from the cursor, so there is no scroll offset to drift.
 */

/**
 * The bar's labels, built ONCE.
 *
 * `MENU.map(…)` in the JSX is a fresh array on every keystroke for a
 * list that cannot change — the table is a module constant. Nothing
 * downstream is memoised, so this buys no re-render; it buys not
 * allocating six strings' worth of array per key in the one component
 * that redraws on every one of them.
 */
export const MENU_LABELS = MENU.map((type) => `${type.icon} ${type.label}`);

/**
 * The least a list may have, on a terminal too narrow to argue with.
 *
 * 🔴 THERE IS NO FIXED COLUMN WIDTH ANY MORE. The levels stood side by
 * side and each one's width was what the ones before it had left,
 * which is how "Setup Claude /ragana-search" came to need a 24-cell
 * box. One list is on screen at a time now and it takes the width.
 */
export const COL_WIDTH = { minPane: 20 } as const;

/**
 * When the terminal does not say its width. A pty without one reports
 * 0, so this stands in for "unknown" as well as for "absent".
 *
 * The HEIGHT is nobody's business any more: with the flag index
 * windowed like every other list, the frame is a fixed seven lines
 * and nothing reads `rows`.
 */
export const DEFAULT_COLS = 80;

export const PROMPT_PLACEHOLDER = 'ask about your documents — the answer comes back quoted';

/**
 * How much of the folder stands under the path being typed.
 *
 * 🔴 DERIVED FROM THE LEVEL'S OWN HEIGHT, MINUS THE FIELD'S LINE.
 * Every level is `MENU_BLOCK_ROWS` tall whatever is in it, so these
 * rows are free — they fill space the box already reserves, and the
 * frame does not move when they appear or go. ONE more would make
 * this the one level that is taller than the others, which is the
 * defect `MENU_BLOCK_ROWS` exists to prevent: the help line and the
 * footer stepping down as the cursor walks, on a frame that is
 * repainted whole.
 */
export const PATH_ROWS = MENU_BLOCK_ROWS - 1;

/**
 * Said instead of the rows, because an empty list under a field is
 * indistinguishable from a field that has not noticed what was typed.
 * Both reasons at once: no such folder, and nothing in it that starts
 * that way.
 */
export const NO_PATHS = 'nothing there';

/** The rows that did not fit, counted rather than silently dropped. */
export const MORE_PATHS = (count: number): string => `… ${count} more`;

/**
 * The two answers to a destructive question, side by side.
 *
 * 🔴 THE CURSOR STARTS ON `No`, and that is the whole guard. This used
 * to be a field that ran nothing until the word `yes` was typed in
 * full — strictly stronger, and asked for as buttons instead — so the
 * default answer has to carry what the typing did: Enter, Enter must
 * never delete a project. `activate()` steps in with this row.
 *
 * The order on screen is the asked-for one; the index is what the
 * cursor walks, so the two are written together and nothing derives
 * one from the other.
 */
export const CONFIRM_BUTTONS = ['Yes', 'No'] as const;
export const CONFIRM_YES = 0;
export const CONFIRM_NO = 1;

/**
 * The two places an agent surface can be installed into.
 *
 * 🔴 THE LABEL IS OURS AND THE PATH IS THE CLI'S — `install.global`
 * and `install.project` out of `--status --json`. Row 0 is the home,
 * which is what `--install` does with no flag, so walking in and
 * pressing Enter agrees with the command line.
 */
export const SCOPE_PROJECT = 1;
export const SCOPE_LABEL = ['Global', 'Current project'] as const;

/**
 * What is about to be deleted, NAMED — "Are you sure?" is not a
 * question, because it does not say what about. What goes with it is
 * the item's own hint on the last line, so this does not repeat it.
 */
export const CONFIRM_QUESTION = (project: string): string =>
  `Delete the project "${project}"?`;
export const NO_LINKS = 'no links yet — Content › Add symlink';
export const NO_RESULTS = 'this project has not been searched yet — Search!';
export const NO_SOURCES = 'that search found nothing';
export const SOURCE_HINT = 'what that search found · Enter prints the whole quote';

/**
 * How much of a quote stands next to its source in the list.
 *
 * 🔴 THE LIST IS ONE LINE PER SOURCE. A quote is a whole passage —
 * the longest in this project's history is a page — and a row that
 * wrapped would take the column's alignment and the frame's height
 * with it. The full text is one Enter away, which is the whole point
 * of the second level.
 */
export const PREVIEW_CHARS = 60;

/** How much of a prompt the breadcrumb carries before it is cut. */
export const CRUMB_CHARS = 40;

/**
 * The project, as the first crumb of the path.
 *
 * 🔴 IT SAYS WHAT IT IS. A bare name between the program and the
 * command reads as another level of the menu — `RAGana › Work ›
 * Search!` gives no hint that "Work" is the knowledge base being
 * searched and not a place in the interface. It is also the only
 * crumb somebody chose the wording of.
 */
export const projectCrumb = (name: string): string => `Project "${name}"`;
