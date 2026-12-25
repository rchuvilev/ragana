import { Text } from 'ink';
import { VIA_LABEL } from '../../../app/citation/citation.consts';
import { TONE_COLOR } from '../atomLine/atomLine.consts';
import type { AtomViaBadgeProps } from './atomViaBadge.d';

/**
 * How a citation was found — the one label that matters more than the
 * score beside it.
 *
 * 🔴 THE WORDS COME FROM src/core/cite.mjs, not from a copy here.
 * "words only" is the case a person should discount and the one the
 * agreement rule drops before a model sees it; the screen, the block a
 * model is handed and the line `--search` prints all read the same
 * label, because naming one hit three ways is three claims about it.
 */
export function AtomViaBadge({ via }: AtomViaBadgeProps) {
  const color = via === 'hybrid' ? TONE_COLOR.ok
    : via === 'vector' ? TONE_COLOR.accent : '#fbbf24';
  return <Text color={color}>{VIA_LABEL[via] ?? via}</Text>;
}
