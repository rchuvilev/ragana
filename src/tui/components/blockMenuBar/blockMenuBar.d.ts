export interface BlockMenuBarProps {
  labels: readonly string[];
  /** Which entry the cursor is on. */
  at: number;
  /** The bar has the keyboard. An inactive bar keeps its entry, dimmed. */
  active: boolean;
}
