import { useEffect, useRef, useState } from 'react';
import { Box, useInput } from 'ink';
import { useApp } from '../../../app/app/app.logic';
import { DEFAULT_OPTIONS, FIELDS, GROUP_TITLE } from '../../../app/options/options.consts';
import { invalid, stepped, typed, valueOf } from '../../../app/options/options.logic';
import type { Field } from '../../../app/options/options.d';
import { AtomInput } from '../atomInput/atomInput';
import { AtomLine } from '../atomLine/atomLine';
import { BlockOptionRow } from '../blockOptionRow/blockOptionRow';
import { CHOICE_MARK, DEFAULT_MARK, OPTIONS_HELP } from './screenOptions.consts';

/**
 * The options, as a list the cursor walks.
 *
 * 🔴 IT EDITS THE SHARED STATE AND NOTHING ELSE. Every row writes
 * straight back through `setOptions`, so the search that runs after the
 * panel closes is the one that was on screen — a panel with a local
 * copy and an "apply" step is the version where the two disagree.
 *
 * It is a SCREEN rendered by another screen, which the layering allows
 * for one reason: unmounting the search screen would unmount its
 * <Static>, and a fresh <Static> reprints every answer of the session.
 * So the panel replaces the question, not the screen.
 *
 * What it does not own: Esc and Ctrl+O. They stay with the screen
 * behind it, where Esc already means "stop the command that is
 * running" — a key that means two things in two places is the one
 * nobody can press confidently.
 */
export function ScreenOptions() {
  const { state, actions } = useApp();
  const [at, setAt] = useState(0);

  // 🔴 BOTH OF THESE ARE READ THROUGH A REF, and it is a defect that
  // taught it: keys that arrive before the next render reach the SAME
  // handler closure, so ↓ then → stepped the field the cursor had
  // LEFT, and → → moved a choice one place instead of two. React state
  // is a render-time snapshot; a key handler needs the value as of the
  // key, which is what these hold.
  const cursor = useRef(0);
  cursor.current = at;
  const options = useRef(state.options);
  options.current = state.options;

  /**
   * 🔴 THE TEXT FIELD IS SAVED WHEN THE PANEL CLOSES, the others the
   * moment they change. Saving on every keystroke would mean a process
   * per character of "deu+eng" — and the indexing run saves again
   * before it starts, so nothing typed can reach the index unwritten.
   *
   * 🔴 THROUGH A REF, WITH NO DEPENDENCY. `actions` is rebuilt by the
   * provider on every render, so listing it re-ran this effect — and
   * its cleanup — on every keystroke: one write per FRAME instead of
   * one per close. Caught by the test that asserts typing writes
   * nothing.
   */
  const save = useRef(actions.saveSettings);
  save.current = actions.saveSettings;
  useEffect(() => () => { void save.current(options.current.index); }, []);

  useInput((_input, key) => {
    const field = FIELDS[cursor.current]!;
    const move = (delta: number) => {
      cursor.current = (cursor.current + delta + FIELDS.length) % FIELDS.length;
      setAt(cursor.current);
    };
    if (key.upArrow) return move(-1);
    if (key.downArrow) return move(+1);

    if (key.return) {
      if (field.kind !== 'action') return;
      // The saved half goes back too, and goes back ON DISK: a reset
      // that left the project's languages where they were would be a
      // reset in appearance only.
      options.current = DEFAULT_OPTIONS;
      actions.setOptions(DEFAULT_OPTIONS);
      void actions.saveSettings(DEFAULT_OPTIONS.index);
      return;
    }

    // ← and → walk a choice and flip a toggle; a text field is typed
    // into instead, and AtomInput leaves the arrows alone.
    const delta = key.rightArrow ? +1 : key.leftArrow ? -1 : 0;
    if (!delta) return;
    const next = stepped(options.current, field, delta);
    if (next === options.current) return;
    options.current = next;
    actions.setOptions(next);
    // A toggle and a choice are one decision each, so each is written
    // as it is made. Writes queue, so two quick presses keep their order.
    if (field.group === 'index') void actions.saveSettings(next.index);
  });

  /** What an empty text field shows: the number the command would use. */
  const shown = (f: Field): string => {
    const value = valueOf(state.options, f);
    if (value) return value;
    const fallback = f.defaultOf ? state.status?.defaults?.[f.defaultOf] : undefined;
    return fallback === undefined ? (f.placeholder ?? '') : DEFAULT_MARK(String(fallback));
  };

  return (
    <Box flexDirection="column" marginTop={1}>
      {FIELDS.map((f, i) => (
        <Box key={`${f.group}.${f.key}`} flexDirection="column">
          {/* A heading before the first field of each group. The reset
              row belongs to neither and gets none. */}
          {f.kind !== 'action' && (i === 0 || FIELDS[i - 1]!.group !== f.group)
            ? <AtomLine text={GROUP_TITLE[f.group]} tone="muted" bold />
            : null}
          <BlockOptionRow label={f.label} hint={f.hint} selected={i === at}>
            {i === at && f.kind === 'text' ? (
              <AtomInput
                value={valueOf(state.options, f)}
                placeholder={shown(f)}
                onChange={(text) => actions.setOptions(typed(state.options, f, text))}
                onSubmit={() => {}}
              />
            ) : (
              <AtomLine
                text={f.kind === 'choice' && i === at
                  ? `${CHOICE_MARK.left}${valueOf(state.options, f)}${CHOICE_MARK.right}`
                  : shown(f)}
                // A value the command cannot use is marked rather than
                // refused: `0` is typeable on the way to `0.8`, and a
                // field that rejected it could not be typed into.
                tone={invalid(state.options, f) ? 'warn'
                  : valueOf(state.options, f) ? (i === at ? 'accent' : 'plain') : 'muted'}
              />
            )}
          </BlockOptionRow>
        </Box>
      ))}
      <AtomLine text={OPTIONS_HELP} tone="muted" />
    </Box>
  );
}
