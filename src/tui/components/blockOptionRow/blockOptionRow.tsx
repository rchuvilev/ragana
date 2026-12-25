import { Box } from 'ink';
import { AtomLine } from '../atomLine/atomLine';
import type { BlockOptionRowProps } from './blockOptionRow.d';

/** Label, value, and what the option means — one line of the panel. */
export function BlockOptionRow({ label, hint, selected, children }: BlockOptionRowProps) {
  return (
    <Box flexDirection="row" gap={1}>
      <Box width={2} flexShrink={0}>
        <AtomLine text={selected ? '›' : ' '} tone="accent" bold />
      </Box>
      <Box width={16} flexShrink={0}>
        <AtomLine text={label} tone={selected ? 'plain' : 'muted'} bold={selected} />
      </Box>
      <Box width={22} flexShrink={0}>{children}</Box>
      {/* The hint is shown for the selected row only: ten hints at once
          is a wall of text, and the one that matters is where the
          cursor is. */}
      {selected ? <AtomLine text={hint} tone="muted" /> : null}
    </Box>
  );
}
