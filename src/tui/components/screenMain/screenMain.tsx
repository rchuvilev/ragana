import { useRef, useState } from 'react';
import { Box, Static, useInput, useStdout } from 'ink';
import { useApp } from '../../../app/app/app.logic';
import { cancelRunning } from '../../bridge';
import { AtomInput } from '../atomInput/atomInput';
import { AtomLine } from '../atomLine/atomLine';
import { BlockCitation } from '../blockCitation/blockCitation';
import { BlockHeader } from '../blockHeader/blockHeader';
import { BlockMenuBar } from '../blockMenuBar/blockMenuBar';
import { BlockMenuColumn } from '../blockMenuColumn/blockMenuColumn';
import { ScreenOptions } from '../screenOptions/screenOptions';
import { pathHints } from '../../paths';
import type { Nav } from './screenMain.d';
import {
  BUSY_HELP, COL_WIDTH, CONFIRM_BUTTONS, CONFIRM_NO, CONFIRM_QUESTION, CONFIRM_YES,
  DEFAULT_COLS, HELP, KEYS, MORE_PATHS, NO_PATHS, PATH_ROWS, SCOPE_PROJECT,
  MENU_BLOCK_ROWS, MENU_LABELS, MENU_ROWS, PROMPT_PLACEHOLDER, projectCrumb,
  WORKING,
} from './screenMain.consts';
import {
  barRows, emptyOf, entryWith, hintOf, moved, openList, paneOf, pathField, pathOf,
  rowsOf, shifted, stepsIn, tabbed,
} from './screenMain.logic';

/** The tone a log entry is printed in. */
const TONE = { ok: 'ok', warn: 'warn', dim: 'muted' } as const;

const START: Nav = { col: 0, type: 0, sub: 0, row: 0 };

/**
 * The whole interface: a header, a status line, a menu bar with the
 * chosen entry's items under it, and — once Enter has been pressed —
 * what the command acts on, in their place.
 *
 * 🔴 ANSWERS GO THROUGH <Static>, the live frame stays small. Ink
 * redraws its frame in place, so a frame taller than the terminal is
 * redrawn into a window that cannot hold it — and a citation is a whole
 * quote. <Static> prints an answer once, ABOVE the frame, where the
 * terminal's own scrollback keeps it: real scrolling instead of a
 * viewport of ours, and the search before this one is still readable.
 *
 * 🔴 EVERY ENTRY RUNS A COMMAND AND NOTHING ELSE. The menu is a table
 * (src/app/menu/) naming actions, and every action is one CLI call —
 * the screen never decides what a command does, which is why it cannot
 * drift from the command line.
 */
export function ScreenMain() {
  const { state, actions } = useApp();
  const [panel, setPanel] = useState(false);
  const [nav, setNav] = useState<Nav>(START);
  const [draft, setDraft] = useState('');

  // 🔴 EVERYTHING A KEY HANDLER READS GOES THROUGH A REF. Keys that
  // arrive before the next render reach the SAME closure, so a cursor
  // read from the render would make ↓ then Enter act on the row the
  // cursor had just left. `busy` taught this first; here it decides
  // what gets deleted.
  const navAt = useRef(nav);
  navAt.current = nav;
  const text = useRef(draft);
  text.current = draft;
  const now = useRef(state);
  now.current = state;
  const open = useRef(panel);
  open.current = panel;

  /**
   * Every move of the cursor goes through here, which is why the draft
   * can be cleared here too.
   *
   * The draft belongs to the pane that asked for it: walking away from
   * a field must not leave a path typed for "Add symlink" sitting in
   * "Create project".
   *
   * 🔴 CLEARED WITH THE MOVE AND NOT IN AN EFFECT AFTER IT. As
   * `useEffect([nav.type, nav.sub])` it ran a render too late, and
   * `text.current` — which is what Enter reads — still held the old
   * draft until that render. Two keys in one tick (Esc then Enter, an
   * `--add` typed and abandoned) acted on text the screen had already
   * stopped showing. The move IS the event; the reset belongs to it.
   */
  const go = (next: Nav) => {
    const at = navAt.current;
    if (next.type !== at.type || next.sub !== at.sub) {
      // 🔴 A PRESET FILLS THE FIELD, and it is applied HERE for the
      // same reason the clear is: the move is the event. An effect
      // would leave `text.current` empty for one render, and Enter
      // reads `text.current` — so accepting the default port with a
      // single Enter would have submitted nothing.
      const nextPane = paneOf(next);
      const preset = nextPane.kind === 'text' ? nextPane.preset ?? '' : '';
      text.current = preset;
      setDraft(preset);
    }
    navAt.current = next;
    setNav(next);
  };

  /**
   * Enter: into what the command acts on, or — if that is nothing to
   * fill in or pick from — the command itself.
   *
   * 🔴 A `run` ITEM NEVER GETS A SCREEN. It has nothing to choose and
   * nothing to type, so the screen it would get is the words "Enter
   * runs it" and a second Enter to do what the first one plainly
   * meant. That is what makes "(Re)Index" one key from the bar.
   */
  function activate(): void {
    const at = navAt.current;
    if (at.col > 0) return runPane(at);
    // 🔴 A SAVED SEARCH IS THE ONE OPEN LIST WITH SOMETHING UNDER IT.
    // For a project or a link the rows under the bar are what the
    // command acts on, so Enter acts; a search opens into its own
    // sources, so Enter reads it and steps in. The row index starts
    // again, because the list it pointed into is not this one.
    // 🔴 THE ONE ENTRY THAT OPENS A SCREEN. Every other pane names a
    // command; the panel is this screen's own state, so the menu can
    // only point at it. Ctrl+O still toggles it from anywhere.
    if (paneOf(at).kind === 'settings') { setPanel(true); return; }
    if (stepsIn(at)) {
      const row = barRows(at, now.current)[at.row];
      if (!row?.id) return;
      void actions.openSearch(row.id);
      return go({ ...shifted(at, +1), row: 0 });
    }
    if (openList(at) || paneOf(at).kind === 'run') return runPane(at);
    // 🔴 A DESTRUCTIVE LEVEL OPENS ON `No`. Every other pane enters
    // with whatever row it had, which is 0 — and row 0 here is the
    // button that deletes a project. The guard this replaced was a
    // word typed in full, so Enter, Enter must still do nothing.
    if (paneOf(at).kind === 'confirm') return go({ ...shifted(at, +1), row: CONFIRM_NO });
    return go(shifted(at, +1));
  }

  /**
   * What Enter does once there is nothing left to walk into.
   *
   * 🔴 SPENDING THE DRAFT CLEARS THE REF TOO, not only the state.
   * `setDraft('')` alone leaves `text.current` holding the text until
   * the next render, and a second Enter in the SAME tick reads it and
   * submits again. `act()` happens to swallow the repeat because the
   * first command is still running, but a guard one layer away is not
   * a reason to leave the wrong value here.
   */
  function spend(): void { text.current = ''; setDraft(''); }

  function runPane(at: Nav): void {
    const pane = paneOf(at);
    const typed = text.current.trim();
    const s = now.current;
    const row = rowsOf(pane, s)[at.row];

    /**
     * 🔴 A COMMAND THAT WAS ASKED FOR LEAVES THE MENU AT THE TOP.
     * What it did is in the scrollback and what it changed is in the
     * status line; the screen it ran from has nothing left to say,
     * and staying there one Enter away from running it again is how
     * a project gets deleted twice. Only on a command that actually
     * fired — an empty field and a half-typed `yes` stay put.
     */
    const done = () => go({ ...at, col: 0 });

    switch (pane.kind) {
      // The second Enter: the whole quote, where the list showed its
      // first sixty characters.
      case 'results':
        if (row) actions.showSource(at.row);
        return;
      case 'projects': if (row) { void actions.useProject(row.label); done(); } return;
      case 'links': if (row) { void actions.removeLink(row.label); done(); } return;
      case 'text': if (typed) { void actions[pane.act](typed); spend(); done(); } return;
      // 🔴 The question is asked HERE and `--force` is passed: the
      // CLI's own confirmation needs a TTY the child process has not
      // got. `No` is a way back and not a no-op — the level has
      // nothing else to do once it is answered.
      // 🔴 DISPATCHED ON `pane.act`. It used to call `removeProject`
      // whatever the entry said, so the second confirm entry ever
      // added would have deleted the project instead of doing its own
      // job — a confirmation dialog that does something other than
      // what it asked about is the worst shape this bug can take.
      case 'confirm':
        if (at.row === CONFIRM_YES) {
          if (pane.act === 'uninstallAgents') void actions.uninstallAgents();
          else void actions.removeProject(s.status?.project ?? '');
          done();
        } else {
          go(shifted(at, -1));
        }
        return;
      // Where to install, as a list of two: the home or this project.
      // Row 1 is the project, and that is the only thing the screen
      // decides — the paths and the default are the CLI's.
      case 'scope':
        void actions[pane.act](at.row === SCOPE_PROJECT);
        done();
        return;
      case 'run':
        if (pane.act === 'index') void actions.index(s.options.index);
        else void actions[pane.act]();
        done();
        return;
      case 'prompt': if (typed) { void actions.search(typed, s.options.search); done(); } return;
      default: return;
    }
  }

  useInput((input, key) => {
    if (key.escape) {
      // Esc means one thing at a time: stop the command that is
      // running, put the panel away, or step back a column.
      if (now.current.busy) { cancelRunning(); return; }
      if (open.current) { setPanel(false); return; }
      if (navAt.current.col > 0) go(shifted(navAt.current, -1));
      return;
    }

    // 🔴 NOTHING BUT ESC WHILE A COMMAND RUNS. `act()` refuses a
    // second one anyway, so every other key was already a key that
    // did nothing — but it moved the cursor while doing it, and a
    // menu that walks under a command that is not listening is worse
    // than one that does not move.
    if (now.current.busy) return;

    if (key.ctrl) {
      if (input === KEYS.options) { setPanel((was) => !was); return; }
      if (input === KEYS.index) { void actions.index(now.current.options.index); return; }
      // Straight to the question, wherever the cursor was. `Search!`
      // is solo, so one step from the bar IS the field.
      if (input === KEYS.search) {
        return go(shifted({ col: 0, type: entryWith('prompt'), sub: 0, row: 0 }, +1));
      }
      if (input === KEYS.block && text.current.trim()) {
        void actions.agentBlock(text.current.trim(), now.current.options.search);
      }
      return;
    }

    // While the panel is open it owns the arrows; the chords above are
    // the only keys that still reach the menu behind it.
    if (open.current) return;

    // Tab fills in as much of the path as the folder agrees on, and
    // only in the field that takes one — everywhere else it is a key
    // this interface does not use. It reaches here because AtomInput
    // passes it through: '\t' is not a character anybody wants in a
    // path, so the field never consumes it.
    //
    // 🔴 THROUGH THE REF, BOTH WAYS. Enter reads `text.current`, so a
    // `setDraft` alone would leave Tab and Enter in one tick adding
    // the half-typed path the screen had already stopped showing —
    // the same defect the draft reset was moved out of an effect for.
    if (key.tab) {
      if (!pathField(navAt.current)) return;
      const filled = pathHints(text.current).fill;
      if (filled && filled !== text.current) { text.current = filled; setDraft(filled); }
      return;
    }

    // 🔴 TWO AXES, BOTH LIVE AT THE SAME TIME. The bar and the list
    // under it are one level with two cursors, so ←→ pick the kind of
    // command while ↑↓ pick the item — no key switches between them,
    // and nothing has to remember which of the two has "focus".
    // Deeper, where there is only a list, ← is the way back out.
    const at = navAt.current;
    // The two answers of a confirmation sit SIDE BY SIDE, so ←→ walk
    // them there; Esc and `No` are what goes back from that level.
    const sideways = at.col === 1 && paneOf(at).kind === 'confirm';
    if (key.upArrow) return go(moved(at, -1, now.current));
    if (key.downArrow) return go(moved(at, +1, now.current));
    if (key.leftArrow) {
      if (sideways) return go(moved(at, -1, now.current));
      return go(at.col === 0 ? tabbed(at, -1) : shifted(at, -1));
    }
    if (key.rightArrow) {
      if (sideways) return go(moved(at, +1, now.current));
      return at.col === 0 ? go(tabbed(at, +1)) : undefined;
    }
    if (key.return) activate();
  });

  const { stdout } = useStdout();
  // 🔴 `||` and not `??`: a pty with no size reports 0, not undefined —
  // and 0 against a minimum width reads as "very narrow", which hid the
  // logo on exactly the terminals that could draw it.
  // Only the width is read now: with every list three rows tall, the
  // frame is a fixed seven lines and nothing depends on the height.
  const size = stdout as unknown as { columns?: number };
  const columns = Number(size.columns) || DEFAULT_COLS;

  const pane = paneOf(nav);
  const rows = rowsOf(pane, state);

  // What is in the folder being typed. Read on the keystroke and not
  // held anywhere: a list kept in state is a second place the folder
  // lives, and the disk changes under it without saying so.
  // 🔴 The LAST row is given up as soon as there is a row that did not
  // fit, so the count takes the place of an entry rather than adding a
  // line — see PATH_ROWS for why one more line is not free.
  const names = pathField(nav) && draft ? pathHints(draft).names : [];
  const shown = names.length > PATH_ROWS ? names.slice(0, PATH_ROWS - 1) : names;
  const more = names.length - shown.length;

  // 🔴 ONE LIST AT A TIME, SO IT GETS THE WHOLE WIDTH. The levels used
  // to stand side by side and each one's width was what the ones
  // before it had left — which is why "Setup Claude /ragana-search"
  // had to fit in 24 cells. It no longer shares with anything.
  const listWidth = Math.max(COL_WIDTH.minPane, columns - 1);

  return (
    <Box flexDirection="column">
      <Static items={state.printed}>
        {(item, i) => (
          <Box key={i} flexDirection="column" marginTop={1}>
            {item.kind === 'citations'
              ? item.items.map((c, n) => (
                <BlockCitation key={`${c.path}#${n}`} citation={c} index={n + 1} />
              ))
              : null}
            {item.kind === 'block' ? <AtomLine text={item.text} /> : null}
            {item.kind === 'log'
              ? <AtomLine text={item.text.replace(/\n/g, ' · ')} tone={TONE[item.tone]} />
              : null}
          </Box>
        )}
      </Static>

      {/* 🔴 EVERY LINE HERE IS REDRAWN ON EVERY KEYSTROKE. Ink has no
          partial diff: it erases the frame and writes it again, so the
          height of this box is the cost of a key. Hence no decorative
          blank lines, and every line that can grow is truncated. */}
      <Box flexDirection="column">
        <BlockHeader path={[projectCrumb(state.status?.project ?? '—'), ...pathOf(nav, state)]} />

        {/* 🔴 THE TWO ORANGE LINES FRAME THE MENU, and which is which
            is not arbitrary: what is TRUE right now (the project, its
            counts, the programs, the progress) sits at the top where
            the eye lands after the name, and what the thing under the
            cursor WOULD DO is the last line, next to the keys that do
            it. Both are outside the branch below, so a running
            command and the options panel keep them. */}

        {/* 🔴 WHILE IT RUNS, THE MENU IS NOT THERE. The status takes
            its place at the same height, so nothing below moves, and
            the help line says the one key that still works. Showing a
            walkable menu over a command that refuses to be
            interrupted is what makes a busy program look broken. */}
        {state.busy ? (
          <Box flexDirection="column">
            {/* The same height as the menu it replaces. */}
            <Box flexDirection="column" height={MENU_BLOCK_ROWS}>
              <AtomLine text={state.progress || WORKING} tone="accent" wrap="truncate" />
            </Box>
            <AtomLine text={BUSY_HELP} wrap="truncate" />
          </Box>
        ) : panel ? <ScreenOptions /> : (
          <Box flexDirection="column">
            {/* 🔴 CHOOSING A COMMAND IS ONE SCREEN WITH TWO CURSORS:
                the bar across the top and the chosen entry's items
                straight under it, each on its own axis. What the
                command ACTS ON replaces both — and only then, because
                a project list and a menu on screen together is two
                things answering ↑↓.
                A solo entry draws no list: it would be one row
                repeating the bar entry above it, word for word. */}
            {nav.col === 0 ? (
              <>
                <BlockMenuBar labels={MENU_LABELS} at={nav.type} active />
                {/* A blank line either side, so the list reads as
                    hanging from the band and not welded to it.
                    🔴 A FLOOR AND NOT A HEIGHT (see MENU_ROWS): the
                    menus are all three rows or fewer, but an open
                    list is as long as the projects there are. */}
                <Box flexDirection="column" minHeight={MENU_ROWS} marginY={1}>
                  {/* An entry that is alone and acts on no list draws
                      nothing: one row repeating the bar entry above
                      it, word for word, is noise. */}
                  {barRows(nav, state).length === 0 && !openList(nav) ? null : (
                    <BlockMenuColumn
                      rows={barRows(nav, state)}
                      at={openList(nav) ? nav.row : nav.sub}
                      active
                      width={listWidth}
                      empty={emptyOf(paneOf(nav), 0)}
                      // 🔴 EVERY LIST IS THE SAME THREE ROWS, THE FLAG
                      // INDEX INCLUDED. It used to take whatever the
                      // window had left, on the argument that a
                      // REFERENCE is read rather than walked — and
                      // that made the one entry whose height differed
                      // from every other, so arriving at it pushed the
                      // help line and the footer ten rows down and
                      // leaving it pulled them back. A frame that
                      // jumps as the cursor walks the bar reads as a
                      // redraw bug, and on ink it IS one: every row
                      // below a height change has changed. It scrolls
                      // instead, like the searches and the links.
                      visible={MENU_ROWS}
                    />
                  )}
                </Box>
              </>
            ) : (
              // 🔴 THE SAME HEIGHT AS THE LEVEL ABOVE IT. Entering
              // replaces the band and its list with this; a shorter
              // box would pull the help line and the footer up, and
              // Esc would push them back down.
              <Box flexDirection="column" minHeight={MENU_BLOCK_ROWS}>
                {/* 🔴 EVERY PANE THAT IS A LIST BELONGS HERE. The
                    fall-through is the TYPED one, so a list kind
                    missing from this condition does not fail — it
                    silently draws a text field where the list should
                    be, which is what `results` did. */}
                {pane.kind === 'projects' || pane.kind === 'links'
                  || pane.kind === 'results' || pane.kind === 'scope' ? (
                  <BlockMenuColumn
                    rows={rows}
                    at={nav.row}
                    active
                    width={listWidth}
                    empty={emptyOf(pane)}
                    visible={MENU_ROWS}
                  />
                ) : pane.kind === 'confirm' ? (
                  // 🔴 TWO BUTTONS, CENTRED, AND THE CURSOR ON `No`.
                  // The marker takes the same room on both whether it
                  // is drawn or not — one that appeared on arrival
                  // would shift the pair sideways under the eye
                  // reading it, the same rule the bar follows.
                  <Box flexDirection="column" width={listWidth}>
                    <AtomLine
                      text={CONFIRM_QUESTION(state.status?.project ?? '—')}
                      tone="warn"
                      wrap="truncate"
                    />
                    <Box flexDirection="row" justifyContent="center" gap={4} marginTop={1}>
                      {CONFIRM_BUTTONS.map((label, i) => (
                        <AtomLine
                          key={label}
                          text={nav.row === i ? `› ${label} ‹` : `  ${label}  `}
                          tone={nav.row === i ? 'accent' : 'plain'}
                          bold={nav.row === i}
                        />
                      ))}
                    </Box>
                  </Box>
                ) : (
                  // 🔴 WHAT IS LEFT HERE IS ALWAYS TYPED INTO. A `run`
                  // pane never reaches this level: Enter on its item
                  // runs it where the item is. The screen that said
                  // "Enter runs it" and nothing else went with it.
                  <Box flexDirection="column" width={listWidth}>
                    <Box flexDirection="row" gap={1}>
                      <AtomLine text=">" tone="accent" bold />
                      <AtomInput
                        value={draft}
                        focus={!state.busy}
                        placeholder={pane.kind === 'prompt' ? PROMPT_PLACEHOLDER
                          : pane.kind === 'text' ? pane.placeholder : ''}
                        onChange={setDraft}
                        // Enter is the screen's: one key, one place
                        // that decides what it does.
                        onSubmit={() => {}}
                      />
                    </Box>
                    {/* 🔴 THE FOLDER, UNDER THE PATH BEING TYPED —
                        and `muted`, which is the colour of a
                        placeholder for the same reason: these rows
                        cannot be walked or acted on, they are the
                        program saying what is there. The cursor's
                        violet would promise a list to arrow through.
                        They cost no height: the level reserves
                        MENU_BLOCK_ROWS whatever it draws. */}
                    {draft && pathField(nav) ? (
                      shown.length === 0
                        ? <AtomLine text={NO_PATHS} tone="muted" wrap="truncate" />
                        : (
                          <>
                            {shown.map((name) => (
                              <AtomLine key={name} text={name} tone="muted" wrap="truncate" />
                            ))}
                            {more > 0
                              ? <AtomLine text={MORE_PATHS(more)} tone="muted" wrap="truncate" />
                              : null}
                          </>
                        )
                    ) : null}
                  </Box>
                )}
              </Box>
            )}

            <AtomLine text={HELP} wrap="truncate" />
          </Box>
        )}

        {/* The last line, next to the keys that act on it: what the
            thing under the cursor WOULD DO. */}
        <AtomLine text={hintOf(nav)} tone="brand" italic wrap="truncate" />
      </Box>
    </Box>
  );
}
