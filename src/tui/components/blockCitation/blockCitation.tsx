import { Box } from 'ink';
import { coordinateOf } from '../../../app/citation/citation.logic';
import { AtomLine } from '../atomLine/atomLine';
import { AtomViaBadge } from '../atomViaBadge/atomViaBadge';
import type { BlockCitationProps } from './blockCitation.d';

/**
 * One quote, with everything needed to go and check it.
 *
 * 🔴 THE WHOLE TEXT, not a preview. The first TUI showed eight lines
 * and paged the rest, because it printed into a scrolling terminal and
 * a single search took seventeen presses of Enter — which read as a
 * freeze. The screen renders citations through <Static> now, so they
 * land in the terminal's own scrollback: there is nothing to page, and
 * the quote is whole.
 */
export function BlockCitation({ citation, index }: BlockCitationProps) {
  const coordinate = coordinateOf(citation);
  return (
    <Box flexDirection="column" marginBottom={1}>
      <Box flexDirection="row" gap={1}>
        <AtomLine text={`[${index}]`} tone="accent" bold />
        <AtomLine text={citation.path} />
        {coordinate ? <AtomLine text={coordinate} tone="accent" /> : null}
        <AtomViaBadge via={citation.via} />
        <AtomLine text={Number(citation.score).toFixed(3)} tone="muted" />
      </Box>
      <AtomLine text={citation.text} tone="muted" />
    </Box>
  );
}
