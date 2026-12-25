import { Text, useInput } from 'ink';
import { TONE_COLOR } from '../atomLine/atomLine.consts';
import type { AtomInputProps } from './atomInput.d';

/**
 * A line somebody types into.
 *
 * Ink has no input component, and this is the whole of what one needs
 * to be: characters append, Backspace removes, Enter submits. No
 * cursor movement and no history — the old window's field had none
 * either, and a question is typed once and sent.
 *
 * 🔴 It holds NO state, which is what keeps it an atom: the value
 * lives in the screen, because the screen is what sends it to the CLI.
 * A field that remembered its own text would be a second copy of the
 * query to keep in step.
 */
export function AtomInput({
  value, placeholder, focus = true, onChange, onSubmit,
}: AtomInputProps) {
  useInput((input, key) => {
    if (key.return) { onSubmit(value); return; }
    if (key.backspace || key.delete) { onChange(value.slice(0, -1)); return; }
    // Everything else that is not a character: the screen's own
    // commands (Esc, Ctrl+…) and the keys this field does not
    // implement. Swallowing them here would make them unreachable.
    if (key.ctrl || key.meta || key.escape || key.tab
      || key.upArrow || key.downArrow || key.leftArrow || key.rightArrow
      || key.pageUp || key.pageDown) return;
    if (input) onChange(value + input);
  }, { isActive: focus });

  return value
    ? <Text>{value}{focus ? <Text color={TONE_COLOR.accent}>▌</Text> : null}</Text>
    : <Text color={TONE_COLOR.muted}>{placeholder}</Text>;
}
