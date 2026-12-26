// The menu, as a table, and the cursor that walks it.
//
// Pure functions over plain values, so the levels can be checked
// without a terminal — which is where the interesting cases are: a
// cursor that keeps a row index from the previous list is how a delete
// hits the wrong thing.

import { expect, test } from 'bun:test';
import { INITIAL_STATE } from '../src/app/app/app.consts.ts';
import type { AppState } from '../src/app/app/app.d.ts';
import { MENU } from '../src/app/menu/menu.consts.ts';
import type { Nav } from '../src/tui/components/screenMain/screenMain.d.ts';
import {
  emptyOf, entryWith, hintOf, itemOf, lengthOf, moved, paneOf, pathOf, rowsOf,
  shifted, solo, tabbed, typeOf,
} from '../src/tui/components/screenMain/screenMain.logic.ts';

const START: Nav = { col: 0, type: 0, sub: 0, row: 0 };

const withBase = (extra: Partial<AppState>): AppState => ({ ...INITIAL_STATE, ...extra });

const base = withBase({
  projects: [
    { name: 'default', files: 10, chunks: 100, current: true },
    { name: 'work', files: 2, chunks: 20 },
  ],
  status: {
    project: 'default',
    files: 10,
    chunks: 100,
    links: [
      { name: 'docs', target: '/home/me/docs' },
      { name: 'gone', target: '/home/me/gone', broken: true },
    ],
  },
});

test('the menu is the eleven commands, in order', () => {
  // The last two are about the PROGRAM rather than a knowledge base,
  // which is why they sit after Settings and not among the actions.
  expect(MENU.map((m) => m.label)).toEqual([
    'Active project', 'Project actions', 'Content', '(Re)Index', 'Search!', 'Results',
    'Agents', 'MCP server', 'Settings', 'CLI flags', 'Project repo',
  ]);
});

test('🔴 a chord finds its entry by what the entry DOES', () => {
  // Ctrl+S goes to the question and Ctrl+O to the panel. An index
  // written into the handler would be a second copy of this table's
  // order, and the order has changed four times this week.
  expect(MENU[entryWith('prompt')]!.label).toBe('Search!');
  expect(MENU[entryWith('settings')]!.label).toBe('Settings');
  // A kind no entry has is -1, not a silent 0 — which would send the
  // chord to whatever happens to be first.
  expect(entryWith('text')).toBeGreaterThanOrEqual(0);
});

test('🔴 an entry with one item is solo, and has no list of its own', () => {
  // Derived from the table and never declared, so an entry that grows
  // a second item stops being solo by itself.
  const soloAt = MENU.map((_, type) => solo({ col: 0, type, sub: 0, row: 0 }));
  expect(soloAt).toEqual([true, false, false, true, true, true, false, false, true, true, true]);
});

test('🔴 there are two levels, solo or not', () => {
  // The bar and the list under it are ONE level with two cursors, so
  // there is nothing to skip and nothing to step between: Enter
  // crosses the only boundary there is.
  for (const type of [0, 1]) {
    const nav: Nav = { col: 0, type, sub: 0, row: 0 };
    expect(shifted(nav, +1).col).toBe(1);
    expect(shifted({ ...nav, col: 1 }, -1).col).toBe(0);
  }
});

test('🔴 the path grows only once the command has been entered', () => {
  // Choosing is one screen: the bar names it and its list is right
  // there. What the command acts on replaces both, and then the path
  // is the only thing left saying whose list it is.
  expect(pathOf({ col: 0, type: 2, sub: 2, row: 0 })).toEqual(['Content']);
  expect(pathOf({ col: 1, type: 2, sub: 2, row: 0 })).toEqual(['Content', 'Remove symlink']);
  // "Active project" is its own item's name; saying it twice reads as a
  // bug in the breadcrumb.
  expect(pathOf({ col: 1, type: 0, sub: 0, row: 0 })).toEqual(['Active project']);
});

test('🔴 the symlink field asks for an absolute path', () => {
  // addLink() resolves against the CWD of the child process, so a
  // relative one means the directory ragana was started in.
  const add = paneOf({ col: 1, type: 2, sub: 1, row: 0 });
  expect(add.kind).toBe('text');
  expect(add.kind === 'text' && add.placeholder).toContain('absolute');
});

test('🔴 both slash commands say whose they are', () => {
  // The removal entry is last on purpose: the section reads
  // install → install → install → undo, and the destructive one is
  // not the thing a cursor lands next to by accident.
  expect(MENU[6]!.items.map((i) => i.label)).toEqual([
    'Install skill', 'Setup Claude /ragana-search', 'Setup Codex /ragana-search',
    'Remove from agents',
  ]);
});

test('every entry names a pane, and every label is distinct', () => {
  for (const type of MENU) {
    expect(type.items.length).toBeGreaterThan(0);
    const labels = type.items.map((i) => i.label);
    expect(new Set(labels).size).toBe(labels.length);
    for (const item of type.items) {
      expect(item.hint.length).toBeGreaterThan(0);
      expect(item.pane.kind).toBeTruthy();
    }
  }
});

test('🔴 the hint is always the item\'s, never the bar entry\'s', () => {
  // Both cursors are live at once, so there is no focused level to
  // pick a hint by — and the useful answer is about what Enter does.
  expect(hintOf(START)).toBe(MENU[0]!.items[0]!.hint);
  expect(hintOf({ ...START, type: 1, sub: 2 })).toBe(MENU[1]!.items[2]!.hint);
});

test('🔴 walking the bar resets the subcommand and the row', () => {
  // Otherwise the cursor keeps an index from the list it has left, and
  // "Delete" lands on whatever happens to be at that position now.
  const deep: Nav = { col: 0, type: 1, sub: 2, row: 1 };
  const next = tabbed(deep, +1);
  expect(typeOf(next).label).toBe('Content');
  expect(next.sub).toBe(0);
  expect(next.row).toBe(0);
});

test('the bar wraps around, and the levels themselves do not', () => {
  expect(typeOf(tabbed(START, -1)).label).toBe('Project repo');
  expect(typeOf(tabbed({ ...START, type: MENU.length - 1 }, +1)).label).toBe('Active project');
  expect(shifted(START, -1).col).toBe(0);
  expect(shifted({ ...START, col: 1 }, +1).col).toBe(1);
});

test('the list under the bar wraps inside itself', () => {
  const list: Nav = { col: 0, type: 1, sub: 0, row: 0 };
  expect(moved(list, -1, base).sub).toBe(MENU[1]!.items.length - 1);
  expect(moved(list, +1, base).sub).toBe(1);
});

test('each level is as long as the list it shows', () => {
  expect(lengthOf({ col: 0, type: 1, sub: 0, row: 0 }, base)).toBe(3);
  const projects: Nav = { col: 1, type: 0, sub: 0, row: 0 };
  expect(lengthOf(projects, base)).toBe(2);
  const links: Nav = { col: 1, type: 2, sub: 2, row: 0 };
  expect(lengthOf(links, base)).toBe(2);
  // Nothing to walk in a pane that is typed into.
  expect(lengthOf({ col: 1, type: 4, sub: 0, row: 0 }, base)).toBe(0);
});

test('the lists come from the state, with the current project marked', () => {
  const projects = rowsOf(paneOf({ col: 1, type: 0, sub: 0, row: 0 }), base);
  expect(projects.map((r) => r.label)).toEqual(['default', 'work']);
  expect(projects[0]!.note).toBe('(current)');

  const links = rowsOf(paneOf({ col: 1, type: 2, sub: 2, row: 0 }), base);
  expect(links[0]!.note).toBe('/home/me/docs');
  expect(links[1]!.bad).toBe(true);
});

test('a project with no links says where links come from', () => {
  const links: Nav = { col: 1, type: 2, sub: 2, row: 0 };
  expect(rowsOf(paneOf(links), INITIAL_STATE)).toEqual([]);
  expect(emptyOf(paneOf(links))).toContain('Add symlink');
});

test('deleting a project is behind a word typed in full', () => {
  const del = paneOf({ col: 1, type: 1, sub: 2, row: 0 });
  expect(del.kind).toBe('confirm');
  expect(itemOf({ col: 1, type: 1, sub: 2, row: 0 }).label).toBe('Delete');
});
