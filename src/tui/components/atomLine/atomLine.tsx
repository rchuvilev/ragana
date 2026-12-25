import { Text } from 'ink';
import type { AtomLineProps } from './atomLine.d';
import { TONE_COLOR } from './atomLine.consts';

/** One line of text with a meaning attached to its colour. */
export function AtomLine({ text, tone = 'plain', bold, italic, wrap }: AtomLineProps) {
  return (
    <Text
      color={TONE_COLOR[tone]}
      bold={bold ?? false}
      italic={italic ?? false}
      wrap={wrap ?? 'wrap'}
    >
      {text}
    </Text>
  );
}
