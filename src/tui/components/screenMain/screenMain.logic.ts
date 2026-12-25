// Where the cursor is and what it is standing on — as functions over
// plain values, so the screen holds a position and nothing else.

import type { AppState, LinkRow } from '../../../app/app/app.d';
import type { MenuItem, Pane } from '../../../app/menu/menu.d';
import { MENU } from '../../../app/menu/menu.consts';
import type { MenuRow } from '../blockMenuColumn/blockMenuColumn.d';
import type { Nav } from './screenMain.d';
import {
  CONFIRM_BUTTONS, CRUMB_CHARS, NO_LINKS, NO_RESULTS, NO_SOURCES, PREVIEW_CHARS,
  SCOPE_LABEL, SOURCE_HINT,
} from './screenMain.consts';

export const typeOf = (nav: Nav) => MENU[nav.type % MENU.length]!;

export function itemOf(nav: Nav): MenuItem {
  const items = typeOf(nav).items;
  return items[nav.sub % items.length]!;
}

export const paneOf = (nav: Nav): Pane => itemOf(nav).pane;

/**
 * This entry has nothing to choose between, so it has no list.
 *
 * 🔴 DERIVED, NEVER DECLARED. An entry that grows a second item
 * becomes a list by itself and one that loses its second stops being
 * one — a `solo: true` in the table would be a second truth about the
 * same thing, and the one that gets forgotten.
 */
export const solo = (nav: Nav): boolean => typeOf(nav).items.length === 1;

/**
 * The list under the bar is the COMMAND'S OWN rows, not a list of
 * commands — so there is nothing to enter and Enter acts.
 *
 * 🔴 "Choose active" is the case this exists for. It has one item and
 * that item is a list of projects, so a level in between would be a
 * menu of one leading to the thing it named: ↑↓ to pick a project had
 * to be preceded by an Enter that chose nothing. Now the projects ARE
 * the dropdown.
 *
 * Derived, like `solo`: an entry qualifies by being alone and acting
 * on a list, never by saying so in the table.
 */
export function openList(nav: Nav): boolean {
  if (!solo(nav)) return false;
  const kind = paneOf(nav).kind;
  return kind === 'projects' || kind === 'links' || kind === 'results' || kind === 'flags';
}

/**
 * The rows of the vertical list under the bar: the entry's items, or
 * — when the entry is an `openList` — what the command acts on.
 */
export function barRows(nav: Nav, state: AppState): MenuRow[] {
  // 🔴 `results` IS THE ONE WHOSE TWO LEVELS DIFFER. For a project or
  // a link the rows under the bar ARE the rows the command acts on,
  // so both levels show the same list; a saved search opens into
  // something else entirely — its sources.
  if (openList(nav) && paneOf(nav).kind === 'results') return searchRows(state);
  if (openList(nav)) return rowsOf(paneOf(nav), state);
  if (solo(nav)) return [];
  return typeOf(nav).items.map((item) => ({ label: item.label }));
}

/**
 * One line under the path: what Enter would do.
 *
 * 🔴 ALWAYS THE ITEM'S, never the bar entry's. Both cursors are on
 * screen at once now — ←→ walk the bar, ↑↓ the list under it — so
 * there is no "focused level" to pick a hint by, and the only useful
 * answer is the one about the thing Enter acts on. The bar entry
 * describes itself: its list is right underneath.
 */
export const hintOf = (nav: Nav): string =>
  // The one entry whose two levels do different things, so the line
  // that says what Enter does cannot be the same on both.
  (nav.col === 1 && paneOf(nav).kind === 'results' ? SOURCE_HINT : itemOf(nav).hint);

/**
 * The nesting, for the header: where the cursor is, as names.
 *
 * 🔴 THIS IS WHAT SAYS WHERE YOU ARE once Enter has been pressed.
 * Choosing a command keeps the bar and its list on screen together,
 * but what the command ACTS ON replaces both — and three project
 * names, alone, do not name the thing that produced them. A solo
 * entry contributes once: its item carries the entry's own name.
 */
export function pathOf(nav: Nav, state?: AppState): readonly string[] {
  const here = [typeOf(nav).label];
  if (nav.col !== 1) return here;
  // A saved search is named by what was ASKED, not by the item that
  // opened it — "Results › Results" would say nothing about which of
  // fifty logs is on screen.
  if (paneOf(nav).kind === 'results') {
    const prompt = state?.opened?.prompt;
    if (prompt) here.push(crumb(oneLine(prompt)));
    return here;
  }
  if (!solo(nav)) here.push(itemOf(nav).label);
  return here;
}

/** A prompt is a sentence; a breadcrumb is not. */
const crumb = (text: string): string =>
  (text.length > CRUMB_CHARS ? `${text.slice(0, CRUMB_CHARS - 1)}…` : text);

/**
 * The rows of the last level, when it is a list.
 *
 * They come from the STATE, which came from the CLI: the projects are
 * what `--projects` answered and the links are what `--status` did.
 * A list built from anything else would be a second opinion about
 * what exists.
 */
export function rowsOf(pane: Pane, state: AppState): MenuRow[] {
  if (pane.kind === 'projects') {
    return state.projects.map((p) => ({
      label: p.name,
      note: p.current ? '(current)' : `${p.files} files`,
    }));
  }
  if (pane.kind === 'links') {
    return (state.status?.links ?? []).map((l: LinkRow) => ({
      label: l.name,
      note: l.broken ? 'broken' : l.target,
      bad: l.broken,
    }));
  }
  if (pane.kind === 'flags') {
    // One row per line of `--help`, blank lines included: they are
    // what separates the sections, and a list with them removed reads
    // as one wall of flags.
    return state.flags.map((line) => ({ label: line || ' ' }));
  }
  if (pane.kind === 'results') {
    // Level 1: the sources of the search that was stepped into. The
    // SEARCHES themselves are `searchRows` and live under the bar.
    return (state.opened?.items ?? []).map((item) => ({
      label: item.source,
      note: oneLine(item.text).slice(0, PREVIEW_CHARS),
    }));
  }
  // The two answers ARE the rows of a confirmation, so `moved` and
  // `lengthOf` walk them like any other list — they are only drawn
  // side by side instead of under each other.
  if (pane.kind === 'confirm') return CONFIRM_BUTTONS.map((label) => ({ label }));
  if (pane.kind === 'scope') {
    // 🔴 The paths come from the CLI (`--status --json`), never from
    // this side. An older CLI answers nothing, and then there is one
    // row: the home, which is what `--install` does by itself.
    const where = state.status?.install;
    if (!where) return [{ label: SCOPE_LABEL[0], note: '(the home directory)' }];
    return [
      { label: SCOPE_LABEL[0], note: `(${where.global})` },
      { label: SCOPE_LABEL[1], note: `(${where.project})` },
    ];
  }
  return [];
}

export const emptyOf = (pane: Pane, level = 1): string | undefined => {
  if (pane.kind === 'links') return NO_LINKS;
  // The same pane is empty for two different reasons: no search has
  // been made, or the one that was found nothing.
  if (pane.kind === 'results') return level === 0 ? NO_RESULTS : NO_SOURCES;
  return undefined;
};

/**
 * A prompt as ONE row of a list.
 *
 * ⚠️ A saved prompt is whatever somebody typed, newlines included —
 * this very session saved one with four of them. A row that wraps
 * breaks the column's alignment and the frame's height at once.
 */
const oneLine = (text: string): string => text.replace(/\s+/g, ' ').trim();

/**
 * The searches themselves — what sits under the bar on `Results`.
 *
 * 🔴 FROM THE DISK, NOT FROM THE SESSION. `<project>/searches/` is
 * written by every surface — the CLI, the hook, the skill — and
 * survives a restart, which is exactly when somebody asks what they
 * searched for. A list of what this run happens to remember would be
 * empty on the first screen after one.
 */
export const searchRows = (state: AppState): MenuRow[] =>
  state.searches.map((row) => ({
    id: row.file,
    label: oneLine(row.prompt),
    note: `${row.at} · ${row.sources}`,
  }));

/**
 * How many rows the VERTICAL list at this level has.
 *
 * The bar is not here: it is a line, it is walked sideways, and
 * `tabbed` owns it.
 */
export function lengthOf(nav: Nav, state: AppState): number {
  if (nav.col === 0) return barRows(nav, state).length;
  return rowsOf(paneOf(nav), state).length;
}

/**
 * Where the bar entry with this kind of pane lives.
 *
 * 🔴 FOUND BY WHAT IT DOES, not by its index. Ctrl+S goes to the
 * question and Ctrl+O to the panel; an index written here would be a
 * second copy of the table's order, and the order has changed four
 * times this week.
 */
export function entryWith(kind: Pane['kind']): number {
  return MENU.findIndex((type) => type.items.some((item) => item.pane.kind === kind));
}

/**
 * A field that takes a PATH: Tab completes it and the folder it names
 * stands under it.
 *
 * 🔴 DERIVED FROM THE ACTION, like `solo` and `openList`, rather than
 * a `path: true` in the table. Every text pane but this one is given a
 * NAME — a project's, which is a directory entry the CLI creates and
 * not one that exists yet, so completing it would offer the projects
 * somebody is not creating.
 */
export function pathField(nav: Nav): boolean {
  const pane = paneOf(nav);
  return nav.col === 1 && pane.kind === 'text' && pane.act === 'addPath';
}

/** Has this entry a level under its open list? Only a saved search. */
export const stepsIn = (nav: Nav): boolean =>
  openList(nav) && paneOf(nav).kind === 'results';

/**
 * Which field the cursor of this level lives in.
 *
 * ⚠️ An `openList` level walks `row` and not `sub`: its rows are the
 * command's, and `sub` has nowhere to point — the entry has exactly
 * one item. Walking `sub` there would move a cursor nothing draws.
 */
const at = (nav: Nav): number => (nav.col === 0 && !openList(nav) ? nav.sub : nav.row);

/**
 * ↑ and ↓: one step inside the vertical list of this level.
 *
 * Changing the subcommand resets the row: a list belongs to the pane
 * that produced it, and keeping an index from the previous one is how
 * a delete hits the wrong thing.
 */
export function moved(nav: Nav, delta: number, state: AppState): Nav {
  const length = lengthOf(nav, state);
  if (length === 0) return nav;
  const next = (at(nav) + delta + length) % length;
  if (nav.col === 0 && !openList(nav)) return { ...nav, sub: next, row: 0 };
  return { ...nav, row: next };
}

/**
 * ← and → along the bar: a different kind of command.
 *
 * It wraps, like every other cursor here, and it resets BOTH levels
 * under it — the dropdown that opens belongs to the entry the cursor
 * landed on, and a `sub` kept from the entry it left would point into
 * a list of a different length.
 */
export const tabbed = (nav: Nav, delta: number): Nav => ({
  ...nav,
  type: (nav.type + delta + MENU.length) % MENU.length,
  sub: 0,
  row: 0,
});

/**
 * One level deeper, or one back. There are only two.
 *
 * 🔴 THE BAR AND ITS LIST ARE ONE LEVEL, not two. They are on screen
 * together and each has its own axis — ←→ the bar, ↑↓ the list — so
 * there is nothing to step between. What Enter crosses is the single
 * boundary left: from choosing a command to what it acts on.
 */
export const shifted = (nav: Nav, delta: number): Nav =>
  ({ ...nav, col: Math.min(1, Math.max(0, nav.col + delta)) });
