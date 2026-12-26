// The screen, against a fake context: what the keys actually run.
//
// 🔴 The confirmation test is why this file exists. "Delete" removes a
// knowledge base, and the only thing between the cursor and that is a
// word typed in full — a component test is the cheapest place to prove
// it, because the expensive place is somebody's index.

import { EventEmitter } from 'node:events';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'bun:test';
import { render } from 'ink-testing-library';
import { render as renderToTerminal } from 'ink';
import type { AppActions } from '../../../app/actions/actions.d';
import type { AppState } from '../../../app/app/app.d';
import { AppContext } from '../../../app/app/app.logic';
import { INITIAL_STATE } from '../../../app/app/app.consts';
import { MENU } from '../../../app/menu/menu.consts';
import { GROUP_TITLE } from '../../../app/options/options.consts';
import { ICON } from '../blockHeader/blockHeader.consts';
import { ScreenMain } from './screenMain';
import {
  BUSY_HELP, CONFIRM_QUESTION, HELP, PROMPT_PLACEHOLDER, projectCrumb,
} from './screenMain.consts';

const tick = () => new Promise((r) => setTimeout(r, 30));

/** What the screen asked for, in order. */
let calls: string[] = [];

const actions = new Proxy({}, {
  get: (_t, name: string) => (...args: unknown[]) => {
    calls.push(`${name}(${args.map((a) => JSON.stringify(a)).join(',')})`);
    return Promise.resolve();
  },
}) as AppActions;

const state: AppState = {
  ...INITIAL_STATE,
  status: { project: 'work', files: 3, chunks: 30, links: [{ name: 'docs', target: '/docs' }] },
  projects: [
    { name: 'default', files: 1, chunks: 1 },
    { name: 'work', files: 3, chunks: 30, current: true },
  ],
  // Two logs with the SAME prompt on purpose: that is what the file
  // name is the key for.
  searches: [
    { file: 'b.json', at: '2026-12-22 11:00:00', prompt: 'что решили', sources: 2 },
    { file: 'a.json', at: '2026-12-21 10:00:00', prompt: 'что решили', sources: 1 },
  ],
};

function show() {
  calls = [];
  return render(
    <AppContext.Provider value={{ state, actions }}>
      <ScreenMain />
    </AppContext.Provider>,
  );
}

const RIGHT = '\x1b[C';
const LEFT = '\x1b[D';
const DOWN = '\x1b[B';
const UP = '\x1b[A';
const ENTER = '\r';

test('the bar is every command on one line, with its items under it', () => {
  const { lastFrame } = show();
  const frame = (lastFrame() ?? '').replace(/\x1b\[[0-9;]*m/g, '');
  const bar = frame.split('\n').find((l) => l.includes('Content')) ?? '';
  // ⚠️ Only the entries the renderer's width reaches: the bar needs
  // 106 cells with its glyphs and ink-testing-library gives it 100,
  // so the tail is truncated here exactly as it is on a narrow
  // terminal. What this test owns is the ORDER, not the fit — the
  // fit has its own test in blockMenuBar.spec.
  for (const type of MENU.slice(0, 4)) expect(bar).toContain(type.label);
  // 🔴 The list under the bar belongs to the entry the cursor is on,
  // and nothing from any other entry is on screen.
  expect(frame).not.toContain('Add symlink');
  expect(frame).toContain('default');
});

test('🔴 the menu keeps its height whatever entry is chosen', async () => {
  // A box that shrank to fit moved the help line two rows on every ←.
  const { stdin, lastFrame } = show();
  const height = () => (lastFrame() ?? '').split('\n').length;
  const first = height();
  for (let i = 0; i < MENU.length; i += 1) {
    stdin.write(RIGHT);
    await tick();
    expect(height()).toBe(first);
  }
});

test('🔴 a LOADED flag index does not make the frame taller', async () => {
  // The height test above cannot see this: the shared state has no
  // flags, so that pane draws its empty line whatever the rule is.
  // With the real `--help` in it the pane used to take whatever the
  // terminal had left — thirty-odd rows — and the help line and the
  // footer stepped down on arrival and back up on leaving.
  const withFlags = {
    ...state,
    flags: Array.from({ length: 40 }, (_, i) => `  --flag-${i}   what it does`),
  };
  const { stdin, lastFrame } = render(
    <AppContext.Provider value={{ state: withFlags, actions }}>
      <ScreenMain />
    </AppContext.Provider>,
  );
  await tick();
  const height = () => (lastFrame() ?? '').split('\n').length;
  const first = height();
  for (let i = 0; i < MENU.length; i += 1) {
    stdin.write(RIGHT);
    await tick();
    expect(height(), `the frame moved on bar entry ${i + 1}`).toBe(first);
  }
  // …and the list really is the flag index, scrolled rather than cut:
  // the first row is on screen, the fortieth is not.
  const plain = (lastFrame() ?? '').replace(/\x1b\[[0-9;]*m/g, '');
  expect(plain).not.toContain('--flag-39');
});

test('🔴 the two cursors are live at the same time', async () => {
  // ←→ the bar, ↑↓ the list under it, and no key switches between
  // them — that is what makes the two one level.
  const { stdin, lastFrame } = show();
  const plain = () => (lastFrame() ?? '').replace(/\x1b\[[0-9;]*m/g, '');
  stdin.write(RIGHT); await tick();            // Project actions
  expect(plain()).toContain('Rename');
  expect(plain()).toContain('› Create');       // its list opens at the first item
  stdin.write(DOWN); stdin.write(DOWN); await tick();
  expect(plain()).toContain('› Delete');       // ↑↓ walked it without a step in
  expect(plain()).toContain('Content');        // and the bar never left
});

test('🔴 the header carries the path once a command has been entered', async () => {
  const { stdin, lastFrame } = show();
  const plain = () => (lastFrame() ?? '').replace(/\x1b\[[0-9;]*m/g, '');
  expect(plain()).toContain('› Active project');
  stdin.write(RIGHT); stdin.write(RIGHT); await tick();   // Content
  expect(plain()).toContain('› Content');
  stdin.write(DOWN); stdin.write(DOWN); await tick();     // Remove symlink
  stdin.write(ENTER); await tick();
  expect(plain()).toContain('› Content › Remove symlink');
});

test('🔴 entering REPLACES the menu, and Esc brings it back', async () => {
  const { stdin, lastFrame } = show();
  const plain = () => (lastFrame() ?? '').replace(/\x1b\[[0-9;]*m/g, '');
  stdin.write(RIGHT); stdin.write(RIGHT); await tick();   // Content
  stdin.write(DOWN); stdin.write(DOWN); await tick();     // Remove symlink
  stdin.write(ENTER); await tick();                       // into the links
  expect(plain()).toContain('docs');
  expect(plain()).not.toContain('(Re)Index');             // the menu is gone
  stdin.write('\x1b'); await tick();
  expect(plain()).toContain('(Re)Index');
  expect(plain()).toContain('Remove symlink');            // and it kept its place
});

test('🔴 walking the bar resets the list under it', async () => {
  // Project actions has three items and Agents has three others. A
  // `sub` carried across would act on the wrong one.
  const { stdin, lastFrame } = show();
  stdin.write(RIGHT); await tick();                       // Project actions
  stdin.write(DOWN); stdin.write(DOWN); await tick();     // Delete
  stdin.write(RIGHT); stdin.write(RIGHT); stdin.write(RIGHT); stdin.write(RIGHT);
  stdin.write(RIGHT);
  await tick();                                           // Agents
  expect((lastFrame() ?? '')).toContain('Install skill');
  stdin.write(ENTER); await tick();                       // the first item, not the third
  stdin.write(ENTER); await tick();                       // …and where it goes
  expect(calls).toEqual(['installSkill(false)']);
});

test('🔴 installing asks WHERE, and the first answer is the home directory', async () => {
  // The hook and the skill carry the project they were installed
  // with, so a copy per repository buys nothing — but one repository
  // with its own base is a real case, hence a choice rather than a
  // rule. The paths are the CLI's answer (`--status --json`), never
  // built here.
  // This one renders its own provider, so it clears what `show()`
  // would have cleared — the list is shared by the whole file.
  calls.length = 0;
  const withPaths = {
    ...state,
    status: { ...state.status!, install: { global: '/home/me/.claude', project: '/repo/.claude' } },
  };
  const { stdin, lastFrame } = render(
    <AppContext.Provider value={{ state: withPaths, actions }}>
      <ScreenMain />
    </AppContext.Provider>,
  );
  await tick();
  for (let i = 0; i < 6; i += 1) { stdin.write(RIGHT); }
  await tick();                                           // Agents
  stdin.write(ENTER); await tick();                       // Install skill -> where?
  const frame = (lastFrame() ?? '').replace(/\x1b\[[0-9;]*m/g, '');
  expect(frame).toContain('/home/me/.claude');
  expect(frame).toContain('/repo/.claude');
  expect(frame).toContain('› Global');                    // the cursor starts here
  expect(calls).toEqual([]);                              // and nothing has run yet

  stdin.write(DOWN); await tick();
  stdin.write(ENTER); await tick();
  expect(calls).toEqual(['installSkill(true)']);
});

test('🔴 Active project IS the projects — no level in between', async () => {
  // It used to be the first item of a list called "Project": two
  // Enters, neither of which chose anything, before ↑↓ could pick a
  // project. Now the projects are the list under the bar.
  expect(MENU[0]!.label).toBe('Active project');
  const { lastFrame, stdin } = show();
  const frame = () => (lastFrame() ?? '').replace(/\x1b\[[0-9;]*m/g, '');
  expect(frame()).toContain('default');
  expect(frame()).toContain('work');
  expect(calls).toEqual([]);
  stdin.write(ENTER); await tick();           // the first Enter switches
  expect(calls).toEqual(['useProject("default")']);
});

test('🔴 (Re)Index starts on Enter at the bar — there is no screen in between', async () => {
  const { stdin } = show();
  stdin.write(RIGHT); stdin.write(RIGHT); stdin.write(RIGHT); await tick();
  stdin.write(ENTER); await tick();
  expect(calls).toEqual([`index(${JSON.stringify(state.options.index)})`]);
});

test('🔴 Search! asks for the question on Enter at the bar', async () => {
  const { stdin, lastFrame } = show();
  stdin.write(RIGHT); stdin.write(RIGHT); stdin.write(RIGHT); stdin.write(RIGHT);
  await tick();
  stdin.write(ENTER); await tick();
  expect(calls).toEqual([]);                  // it asks, it does not search
  stdin.write('what did we decide'); await tick();
  stdin.write(ENTER); await tick();
  expect(calls).toEqual([`search("what did we decide",${JSON.stringify(state.options.search)})`]);
  // 🔴 And it leaves the menu at the top: the answer is in the
  // scrollback, so the field it was typed into has nothing to show.
  const back = (lastFrame() ?? '').replace(/\x1b\[[0-9;]*m/g, '');
  expect(back).toContain('Active project');
  expect(back).not.toContain('what did we decide');
  // The question itself is kept, for the next one: Enter brings it back.
  stdin.write(ENTER); await tick();
  expect((lastFrame() ?? '')).toContain('what did we decide');
});

test('🔴 a command that fired leaves the menu at the top level', async () => {
  // Staying on the screen it ran from is one Enter away from running
  // it again — which, for "Delete", is a second project.
  const { stdin, lastFrame } = show();
  stdin.write(RIGHT); stdin.write(RIGHT); await tick();   // Content
  stdin.write(DOWN); stdin.write(DOWN); await tick();     // Remove symlink
  stdin.write(ENTER); await tick();                       // into the links
  stdin.write(ENTER); await tick();                       // remove one
  expect(calls).toEqual(['removeLink("docs")']);
  const frame = (lastFrame() ?? '').replace(/\x1b\[[0-9;]*m/g, '');
  expect(frame).toContain('Project actions');             // the bar is back
  expect(frame).not.toContain('/docs');                   // the links are not
});

test('🔴 nothing but Esc gets through while a command runs', async () => {
  const { stdin, lastFrame } = show();
  const busy = { ...state, busy: true, progress: 'indexing 3/10' };
  const { stdin: s2, lastFrame: f2 } = render(
    <AppContext.Provider value={{ state: busy, actions }}>
      <ScreenMain />
    </AppContext.Provider>,
  );
  await tick();
  const frame = () => (f2() ?? '').replace(/\x1b\[[0-9;]*m/g, '');
  // The status stands where the menu was, and says the one key left.
  expect(frame()).toContain('indexing 3/10');
  expect(frame()).not.toContain('Project actions');
  expect(frame()).toContain('Esc cancels');
  // Arrows, Enter and the chords all do nothing.
  s2.write(RIGHT); s2.write(DOWN); s2.write(ENTER); s2.write('\x12');
  await tick();
  expect(calls).toEqual([]);
  expect(frame()).toContain('indexing 3/10');
  void stdin; void lastFrame;
});

test('a list acts on the row under the cursor', async () => {
  const { stdin } = show();
  stdin.write(DOWN); await tick();            // the second project
  stdin.write(ENTER); await tick();
  expect(calls).toEqual(['useProject("work")']);
});

test('a typed pane sends what was typed', async () => {
  const { stdin } = show();
  stdin.write(RIGHT); stdin.write(RIGHT); await tick();   // Content
  stdin.write(DOWN); await tick();                        // Add symlink
  stdin.write(ENTER); await tick();
  stdin.write('/tmp/docs'); await tick();
  stdin.write(ENTER); await tick();
  expect(calls).toEqual(['addPath("/tmp/docs")']);
});

/**
 * A real folder, because the completion reads a real one.
 *
 * Twenty entries so the cap has something to cut: the rows fill the
 * height the level already reserves and the rest are counted, never
 * silently dropped.
 */
const DIR = mkdtempSync(join(tmpdir(), 'ragana-field-'));
mkdirSync(join(DIR, 'alpha'));
writeFileSync(join(DIR, 'beta.txt'), 'x');
for (let i = 0; i < 20; i += 1) writeFileSync(join(DIR, `many-${i}.txt`), 'x');

test('🔴 Tab completes the path, and the folder stands under the field', async () => {
  // The field used to take `~/.claude` and hand it to a command that
  // resolves against the CHILD's cwd — `<somewhere>/~/.claude`, "no
  // such path", into a scrollback nobody was reading. What is typed
  // now has the folder under it as it is typed.
  const { stdin, lastFrame } = show();
  const frame = () => (lastFrame() ?? '').replace(/\x1b\[[0-9;]*m/g, '');
  stdin.write(RIGHT); stdin.write(RIGHT); await tick();   // Content
  stdin.write(DOWN); await tick();                        // Add symlink
  stdin.write(ENTER); await tick();
  stdin.write(`${DIR}/`); await tick();
  expect(frame()).toContain('alpha/');                    // a folder, marked
  expect(frame()).toContain('beta.txt');
  expect(frame()).toContain('more');                      // and what did not fit
  stdin.write('al'); await tick();
  // 🔴 TAB AND ENTER IN THE SAME TICK, and the break test is why. With
  // an `await` between them the render in between refreshes
  // `text.current` from the state, so the test passed with the ref
  // write removed — it was proving the screen redraws, not that Enter
  // sends what Tab filled in. Written as one batch, the ref is the
  // only path from Tab to Enter.
  stdin.write('\t');
  stdin.write(ENTER);
  await tick();
  expect(calls).toEqual([`addPath("${DIR}/alpha/")`]);
});

test('🔴 Tab with nothing to complete keeps what was typed', async () => {
  // It used to replace `<dir>/zzz` with `<dir>/` — the completion
  // deleting the word being completed. Pressed twice, which is what
  // anybody does when the first press appears to do nothing.
  const { stdin, lastFrame } = show();
  stdin.write(RIGHT); stdin.write(RIGHT); await tick();   // Content
  stdin.write(DOWN); await tick();                        // Add symlink
  stdin.write(ENTER); await tick();
  stdin.write(`${DIR}/zzz`); await tick();
  stdin.write('\t'); stdin.write('\t'); await tick();
  expect((lastFrame() ?? '')).toContain(`${DIR}/zzz`);
  stdin.write(ENTER); await tick();
  expect(calls).toEqual([`addPath("${DIR}/zzz")`]);
});

test('Tab outside that field does nothing at all', async () => {
  const { stdin, lastFrame } = show();
  stdin.write(RIGHT); await tick();                       // Project actions › Create
  stdin.write(ENTER); await tick();
  stdin.write('/tm'); await tick();
  stdin.write('\t'); await tick();
  // A project is a NAME the CLI creates, not a path that exists —
  // completing it would offer the projects nobody is creating.
  expect((lastFrame() ?? '')).toContain('/tm');
  stdin.write(ENTER); await tick();
  expect(calls).toEqual(['useProject("/tm")']);
});

test('🔴 the symlink field asks for an ABSOLUTE path', async () => {
  // `addLink` resolves against the CWD of the child process, so a
  // relative one means whatever directory ragana was started in.
  const { stdin, lastFrame } = show();
  stdin.write(RIGHT); stdin.write(RIGHT); await tick();   // Content
  stdin.write(DOWN); await tick();                        // Add symlink
  stdin.write(ENTER); await tick();
  expect((lastFrame() ?? '')).toContain('an absolute path');
});

test('🔴 Delete opens on No, and Enter there deletes nothing', async () => {
  // The guard this replaced was a word typed in full, so the default
  // answer has to carry what the typing did: walking in and pressing
  // Enter must not remove a knowledge base.
  const { stdin, lastFrame } = show();
  stdin.write(RIGHT); await tick();                       // Project actions
  stdin.write(DOWN); stdin.write(DOWN); await tick();     // Delete
  stdin.write(ENTER); await tick();                       // the question
  const frame = (lastFrame() ?? '').replace(/\x1b\[[0-9;]*m/g, '');
  expect(frame).toContain('Yes');
  expect(frame).toContain('› No ‹');                      // the cursor is here
  stdin.write(ENTER); await tick();
  expect(calls).toEqual([]);
  // …and it went back, rather than sitting on a question nobody can
  // answer twice.
  expect((lastFrame() ?? '')).toContain('Rename');
});

test('🔴 Delete runs only after the cursor is moved to Yes', async () => {
  const { stdin } = show();
  stdin.write(RIGHT); await tick();                       // Project actions
  stdin.write(DOWN); stdin.write(DOWN); await tick();     // Delete
  stdin.write(ENTER); await tick();
  stdin.write(LEFT); await tick();                        // No -> Yes
  stdin.write(ENTER); await tick();
  expect(calls).toEqual(['removeProject("work")']);
});

test('🔴 walking away from a field clears what was typed into it', async () => {
  // Otherwise a path typed for "Add symlink" is still there when the
  // cursor comes back to it, and Enter adds it.
  const { stdin, lastFrame } = show();
  stdin.write(RIGHT); stdin.write(RIGHT); await tick();   // Content
  stdin.write(DOWN); await tick();                        // Add symlink
  stdin.write(ENTER); await tick();
  stdin.write('/tmp/docs'); await tick();
  expect(lastFrame()).toContain('/tmp/docs');
  stdin.write('\x1b'); await tick();        // Esc: back to the menu
  stdin.write(DOWN); await tick();          // Remove symlink
  stdin.write(UP); await tick();            // and back to Add symlink
  stdin.write(ENTER); await tick();
  expect(lastFrame()).not.toContain('/tmp/docs');
  stdin.write(ENTER); await tick();
  expect(calls).toEqual([]);                // nothing was carried over
});

test('🔴 an abandoned draft is gone before the next Enter, in the SAME tick', async () => {
  // The last three keys are written in one batch on purpose. The
  // reset used to be a useEffect, which runs a render LATE — so
  // `text.current`, which is what Enter reads, still held the
  // abandoned text and "Rename" fired with a name meant for "Create".
  const { stdin } = show();
  stdin.write(RIGHT); await tick();        // Project actions › Create
  stdin.write(ENTER); await tick();
  stdin.write('foo'); await tick();
  stdin.write('\x1b'); await tick();       // Esc, back to the menu
  stdin.write(DOWN);                       // Rename
  stdin.write(ENTER);                      // into its field
  stdin.write(ENTER);                      // and act
  await tick();
  expect(calls).toEqual([]);
});

test('🔴 Enter twice in one tick submits once', async () => {
  // Spending the draft has to clear the REF and not only the state:
  // the second Enter reads `text.current`, which a `setDraft('')`
  // does not touch until the next render.
  const { stdin } = show();
  stdin.write(RIGHT); await tick();        // Project actions › Create
  stdin.write(ENTER); await tick();
  stdin.write('foo'); await tick();
  stdin.write(ENTER);
  stdin.write(ENTER);
  await tick();
  expect(calls).toEqual(['useProject("foo")']);
});

test('🔴 Results lists the project\'s history, newest first', async () => {
  // From the disk and not from this session: `<project>/searches/` is
  // written by every surface and survives a restart, which is when
  // somebody asks what they searched for.
  const { stdin, lastFrame } = show();
  for (let i = 0; i < 5; i += 1) stdin.write(RIGHT);
  await tick();
  const frame = (lastFrame() ?? '').replace(/\x1b\[[0-9;]*m/g, '');
  expect(frame).toContain('2026-12-22 11:00:00 · 2');
  expect(frame).toContain('2026-12-21 10:00:00 · 1');
  // The row is one line even when the prompt is not — and the two
  // identical prompts are two rows, keyed by their file.
  expect(frame.split('\n').filter((l) => l.includes('что решили'))).toHaveLength(2);
});

test('🔴 Enter on a saved search steps IN, it does not print the lot', async () => {
  // A log holds up to fifty quotes; printing them all buried the one
  // somebody was looking for under everything the search also
  // matched. So the first Enter opens it as a list.
  const { stdin } = show();
  for (let i = 0; i < 5; i += 1) stdin.write(RIGHT);
  await tick();
  stdin.write(ENTER); await tick();
  expect(calls).toEqual(['openSearch("b.json")']);
});

test('🔴 inside a search the rows are one line, and Enter opens the whole quote', async () => {
  const opened = {
    file: 'b.json', at: '2026-12-22 11:00:00', prompt: 'что решили', sources: 2,
    items: [
      { source: 'a.md (p. 2)', text: 'первая строка\nвторая строка\n'.repeat(20) },
      { source: 'b.md', text: 'короткая' },
    ],
  };
  const { stdin, lastFrame } = render(
    <AppContext.Provider value={{ state: { ...state, opened }, actions }}>
      <ScreenMain />
    </AppContext.Provider>,
  );
  calls = [];
  for (let i = 0; i < 5; i += 1) stdin.write(RIGHT);
  await tick();
  stdin.write(ENTER); await tick();          // into the search
  stdin.write(DOWN); await tick();           // its second source
  const frame = (lastFrame() ?? '').replace(/\x1b\[[0-9;]*m/g, '');
  // One line per source: the page-long quote is a preview beside it.
  expect(frame).toContain('a.md (p. 2)');
  expect(frame.split('\n').filter((l) => l.includes('первая строка'))).toHaveLength(1);
  // And the breadcrumb says WHICH search, not just "Results".
  expect(frame).toContain('› Results › что решили');
  stdin.write(ENTER); await tick();
  expect(calls).toEqual(['openSearch("b.json")', 'showSource(1)']);
});

test('🔴 Ctrl+S goes to the question from anywhere', async () => {
  // Ctrl+S is XOFF to a cooked terminal — the key that freezes
  // output — but raw mode clears IXON and it arrives as 0x13.
  // Verified in a pty before it was bound to anything.
  const { stdin, lastFrame } = show();
  stdin.write(RIGHT); stdin.write(RIGHT); await tick();   // somewhere else entirely
  stdin.write('\x13'); await tick();
  const frame = (lastFrame() ?? '').replace(/\x1b\[[0-9;]*m/g, '');
  expect(frame).toContain('› Search!');
  expect(frame).toContain(PROMPT_PLACEHOLDER);
  // And it is the FIELD, not the bar: typing goes into the question.
  stdin.write('что решили'); await tick();
  stdin.write(ENTER); await tick();
  expect(calls).toEqual([`search("что решили",${JSON.stringify(state.options.search)})`]);
});

test('🔴 Settings opens the panel, and runs nothing', async () => {
  // The one entry that points at a screen instead of naming a
  // command. The panel was reachable only by Ctrl+O, which is a key
  // nobody finds once the help line has no room left for it.
  const { stdin, lastFrame } = show();
  // 🔴 FOUND BY WHAT IT DOES, not by a count of keypresses. This was
  // `for (i < 7)` and a new entry inserted before Settings sent the
  // cursor to that entry instead — the test then failed describing
  // the wrong screen. `entryWith` is the same lookup the chords use.
  const steps = MENU.findIndex((m) => m.items.some((i) => i.pane.kind === 'settings'));
  for (let i = 0; i < steps; i += 1) stdin.write(RIGHT);
  await tick();
  stdin.write(ENTER); await tick();
  const frame = (lastFrame() ?? '').replace(/\x1b\[[0-9;]*m/g, '');
  expect(frame).toContain(GROUP_TITLE.search);
  expect(calls).toEqual([]);
  // Esc puts it away again, as Ctrl+O always did.
  stdin.write('\x1b'); await tick();
  expect((lastFrame() ?? '')).not.toContain(GROUP_TITLE.search);
});

test('Ctrl+R indexes from anywhere, with the options the panel holds', async () => {
  const { stdin } = show();
  stdin.write('\x12');                      // Ctrl+R
  await tick();
  expect(calls).toEqual([`index(${JSON.stringify(state.options.index)})`]);
});


/**
 * 🔴 THE HEIGHT OF THE FRAME IS THE COST OF A KEYSTROKE. Ink has no
 * partial diff: it erases the whole frame and writes it again on every
 * key, and a frame that OVERFLOWS the terminal makes it clear and
 * repaint the screen each time instead. So the live frame is measured,
 * and it must not creep: it was 17 lines at 80 columns — a wrapping
 * help line, a wrapping hint and two decorative blank lines — which is
 * most of a short terminal.
 */
const MAX_LINES = 15;

/**
 * Render into a fake terminal and collect every write.
 *
 * ⚠️ The keys go through a QUEUE and a 'readable' event, not a 'data'
 * one: ink reads stdin in paused mode (`readable` + `read()`), so a
 * fake stream that only emits data is never read from at all.
 */
async function renderToStdout(
  columns: number, keys: string[] = [], rows = 24, over: Partial<AppState> = {},
): Promise<string[]> {
  const writes: string[] = [];
  const stdout = new EventEmitter() as unknown as NodeJS.WriteStream;
  Object.assign(stdout, {
    columns, rows, isTTY: true,
    write: (s: string) => { writes.push(s); return true; },
  });
  const queue: string[] = [];
  const stdin = new EventEmitter() as unknown as NodeJS.ReadStream;
  Object.assign(stdin, {
    isTTY: true, setRawMode: () => {}, setEncoding: () => {},
    read: () => queue.shift() ?? null,
    ref: () => {}, unref: () => {}, resume: () => {}, pause: () => {},
  });

  const app = renderToTerminal(
    <AppContext.Provider value={{ state: { ...state, ...over }, actions }}>
      <ScreenMain />
    </AppContext.Provider>,
    { stdout, stdin, exitOnCtrlC: false, patchConsole: false },
  );
  await tick();
  for (const key of keys) {
    queue.push(key);
    stdin.emit('readable');
    await tick();
  }
  app.unmount();
  return writes;
}

/**
 * The tallest the menu block gets: Project › Delete › the confirmation.
 * Row 3 of the dropdown, so the submenu beside it starts three lines
 * down and adds two of its own — five rows against the dropdown's four.
 */
const DEEPEST = [RIGHT, DOWN, DOWN, ENTER];

/**
 * Every frame of the live box.
 *
 * ⚠️ Recognised by a HELP line — either of them, because while a
 * command runs the frame carries BUSY_HELP instead — and not by "is
 * not the picture": the
 * writes also include the erase sequences ink sends on unmount, which
 * carry no text at all — and `.at(-1)` on those is an empty string
 * that every `toContain` fails against for the wrong reason.
 */
const frames = (writes: string[]): string[] =>
  writes.filter((s) => s.includes(HELP) || s.includes(BUSY_HELP));

/**
 * The TALLEST frame, which is what a keystroke costs.
 *
 * 🔴 BY LINES AND NOT BY LENGTH. The widest frame is the bar — 79
 * cells on one line — and it is also the shortest, so sorting by
 * character count measured the cheapest frame and called it the worst.
 */
const liveFrame = (writes: string[]): string =>
  frames(writes).sort((a, b) => b.split('\n').length - a.split('\n').length)[0] ?? '';

/** The frame as it stands after the last key. */
const finalFrame = (writes: string[]): string => frames(writes).at(-1) ?? '';

test('🔴 the live frame stays short without the picture, at every width', async () => {
  // This is what a terminal too short for the picture gets, and the
  // part that may not creep. Measured at DEEPEST too, because a
  // deeper level can be taller than the opening one.
  //
  // 🔴 First prove the keys arrive at all. The fake stdin is read in
  // paused mode, so a queue that is never drained would leave every
  // measurement below taken at the OPENING position — a test that
  // passes by measuring the wrong thing.
  expect(finalFrame(await renderToStdout(100, DEEPEST))).toContain(CONFIRM_QUESTION('work'));

  for (const columns of [120, 100, 80, 60]) {
    for (const keys of [[], DEEPEST]) {
      expect(liveFrame(await renderToStdout(columns, keys)).split('\n').length)
        .toBeLessThanOrEqual(MAX_LINES);
    }
  }
});

test('🔴 the glyph and the project are on the first line', async () => {
  // The glyph used to be dropped on a terminal that repaints slowly;
  // one emoji on a line that changes only when the path does is not
  // worth a switch. The project leads the path because a list of
  // three names does not say whose they are.
  const frame = finalFrame(await renderToStdout(100));
  expect(frame).toContain(ICON.name);
  expect(frame).toContain(`› ${projectCrumb(state.status!.project)} ›`);
});

test('🔴 the frame is the same height at every level, and while busy', async () => {
  // `MENU_BLOCK_ROWS` claims all three are the same: the bar with its
  // list, what a command acts on, and the status that replaces both
  // while one runs. Only the first was covered — and a height that
  // differs moves the help line and the footer, which on a frame
  // repainted whole is not cosmetic, it IS the repaint.
  const rows = (writes: string[]): number => finalFrame(writes).split('\n').length;
  const top = rows(await renderToStdout(100));
  // Content › Remove symlink › the links — level 1 with a list.
  const list = rows(await renderToStdout(100, [RIGHT, RIGHT, DOWN, DOWN, ENTER]));
  expect(list).toBe(top);
  // Project actions › Delete › the confirmation — level 1 with a field.
  expect(rows(await renderToStdout(100, DEEPEST))).toBe(top);
  // And the status that replaces the menu while a command runs.
  const busy = rows(await renderToStdout(100, [], 24, { busy: true, progress: 'indexing 3/10' }));
  expect(busy).toBe(top);
  // 🔴 …and the field with a FOLDER under it. Those rows fill the
  // height this box already reserves — one more and this would be the
  // one level that is taller than the others, which is the whole
  // defect MENU_BLOCK_ROWS exists against.
  const typed = await renderToStdout(100, [RIGHT, RIGHT, DOWN, ENTER, `${DIR}/`]);
  expect(finalFrame(typed)).toContain('alpha/');
  expect(rows(typed)).toBe(top);
});
