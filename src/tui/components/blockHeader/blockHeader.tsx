import { Box } from 'ink';
import { AtomLine } from '../atomLine/atomLine';
import type { BlockHeaderProps } from './blockHeader.d';
import { ICON, ICON_WIDTH, TITLE_ANA, TITLE_RAG } from './blockHeader.consts';

/**
 * One glyph, then a line of text.
 *
 * ⚠️ Emoji width is the terminal's own business — 🖥️ carries a
 * variation selector and is drawn one cell wide by some terminals and
 * two by others — so the glyph sits in a FIXED-WIDTH box and the text
 * after it lines up either way.
 */
function Line({ icon, children }: { icon: string; children: React.ReactNode }) {
  return (
    <Box flexDirection="row">
      <Box width={ICON_WIDTH} flexShrink={0}><AtomLine text={icon} /></Box>
      {children}
    </Box>
  );
}

/**
 * The name and where the cursor is — one line.
 *
 * 🔴 THE PATH IS HERE BECAUSE ONE LIST IS ON SCREEN AT A TIME. The
 * menu used to show every level side by side, so the way in was
 * readable off the columns; now entering an item REPLACES the list
 * with the one below it, and without this line a list of three
 * project names would not say whose names they are — nor which
 * project they belong to, which is why the path starts with it.
 */
export function BlockHeader({ path }: BlockHeaderProps) {
  return (
    <Box flexDirection="column" flexShrink={0}>
      <Line icon={ICON.name}>
        {/* The whole first line is bold: it is the one that changes,
            and it is the only one left. One <Text> for the
            path and not one per segment — every coloured segment is an
            escape sequence paid for again on the next keystroke. */}
        <Box flexDirection="row" gap={1}>
          {/* One word, two styles, and no gap between them. */}
          <Box flexDirection="row">
            <AtomLine text={TITLE_RAG} tone="accent" bold italic />
            <AtomLine text={TITLE_ANA} tone="accent" bold />
          </Box>
          <AtomLine text={path.map((p) => `› ${p}`).join(' ')} tone="brand" bold wrap="truncate" />
        </Box>
      </Line>
    </Box>
  );
}
