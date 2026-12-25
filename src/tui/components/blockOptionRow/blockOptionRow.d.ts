import type { ReactNode } from 'react';

export interface BlockOptionRowProps {
  label: string;
  /** What the option does, in the words the command's help uses. */
  hint: string;
  /** The cursor is on this row. */
  selected: boolean;
  /**
   * The value, as whatever renders it: a line of text, or a field being
   * typed into. The row is layout and knows nothing about options.
   */
  children: ReactNode;
}
