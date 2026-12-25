import { Box, Text } from 'ink';
import { TONE_COLOR } from '../atomLine/atomLine.consts';
import type { BlockMenuBarProps } from './blockMenuBar.d';
import { BAR_GAP, MARKER } from './blockMenuBar.consts';

/**
 * The top level of the menu: one band across the screen.
 *
 * 🔴 ONE <Text> FOR THE WHOLE ROW, with the entries nested inside it.
 * Every separate coloured <Text> is another escape sequence the
 * terminal parses, on a frame that is written again on every
 * keystroke — and the picture above already costs it sixteen rows of
 * those.
 *
 * 🔴 THE SELECTION IS A GLYPH AND NOT ONLY A COLOUR. Under NO_COLOR
 * every colour collapses to the same ink, and a bar whose only cursor
 * was a colour would show nothing selected at all.
 *
 * A rule above and below, and no sides: a band across the screen, not
 * a box around six words.
 */
export function BlockMenuBar({ labels, at, active }: BlockMenuBarProps) {
  // The gap goes BETWEEN entries and not after every one of them: the
  // two cells it saves at the end are the two the bar needs to still
  // fit 80 columns.
  const cells = labels.map((label, i) =>
    `${i ? ' '.repeat(BAR_GAP) : ''}${i === at ? MARKER.on : MARKER.off} ${label}`);
  return (
    <Box
      borderStyle="single"
      borderColor={TONE_COLOR.muted}
      borderTop
      borderBottom
      borderLeft={false}
      borderRight={false}
    >
      <Text wrap="truncate">
        {cells.map((cell, i) => (
          <Text
            key={labels[i]}
            color={i === at && active ? TONE_COLOR.accent : TONE_COLOR.plain}
            bold={i === at}
          >
            {cell}
          </Text>
        ))}
      </Text>
    </Box>
  );
}
