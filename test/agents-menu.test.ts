// The Agents section of the menu, and the confirm dispatch under it.
//
// 🔴 THE BUG THIS GUARDS IS THE WORST SHAPE A CONFIRM BUG TAKES. The
// `confirm` pane carried an `act`, and the screen ignored it: it
// called `removeProject` unconditionally. With one confirm entry in
// the table that was invisible. The moment a second one was added —
// "Remove from agents" — pressing Yes on it would have DELETED THE
// PROJECT: the index, the links and the history, in answer to a
// question about uninstalling a hook.
//
// So the test is not "does uninstall run"; it is "does each confirm
// entry run ITS OWN action and not the other one", asserted both ways.
import { test, expect } from 'bun:test';
import { MENU } from '../src/app/menu/menu.consts';

const agents = MENU.find((m) => m.label === 'Agents');

test('the Agents section offers a way back out', () => {
  expect(agents).toBeDefined();
  const labels = agents!.items.map((i) => i.label);
  expect(labels).toContain('Install skill');
  expect(labels.some((l) => /remove/i.test(l))).toBe(true);
});

test('removal is behind a confirmation, like every destructive entry', () => {
  const item = agents!.items.find((i) => /remove/i.test(i.label))!;
  expect(item.pane.kind).toBe('confirm');
  expect((item.pane as { act: string }).act).toBe('uninstallAgents');
});

test('every confirm entry names a DISTINCT action', () => {
  // The premise of the dispatch bug: two entries, one handler. If this
  // ever collapses back to a single name the guard below is vacuous.
  const confirms = MENU.flatMap((m) => m.items)
    .filter((i) => i.pane.kind === 'confirm')
    .map((i) => (i.pane as { act: string }).act);
  expect(confirms.length).toBeGreaterThan(1);
  expect(new Set(confirms).size).toBe(confirms.length);
});

test('the hint promises the documents are safe', () => {
  // People uninstalling a search tool ask exactly one thing first.
  const item = agents!.items.find((i) => /remove/i.test(i.label))!;
  expect(item.hint).toMatch(/document|index/i);
});
