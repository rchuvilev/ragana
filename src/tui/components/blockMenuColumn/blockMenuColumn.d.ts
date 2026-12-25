export interface MenuRow {
  label: string;
  /**
   * What the action takes, when the label is not it.
   *
   * A project and a link ARE their names; a saved search is a file
   * whose label is the prompt — which repeats, wraps and is not a
   * key. Absent means "the label is the key", which is how the first
   * two still work.
   */
  id?: string | undefined;
  /** Shown dim after the label: a count, a target, "(current)". */
  note?: string | undefined;
  /** Something is wrong with this row — a broken link. */
  bad?: boolean | undefined;
}

export interface BlockMenuColumnProps {
  /** A heading over the rows. Omitted under the bar, which is one. */
  title?: string | undefined;
  rows: readonly MenuRow[];
  /** Which row the cursor is on. */
  at: number;
  /** This column has the keyboard. An inactive one keeps its cursor, dimmed. */
  active: boolean;
  width: number;
  /**
   * How many rows are on screen at once. The rest are scrolled to.
   *
   * 🔴 A LIST FROM DATA HAS NO BOUND. The menu's own lists are three
   * rows at most, but the saved searches are fifty and a project's
   * links are however many there are — drawn whole they make the
   * frame taller than the terminal, and ink stops diffing a frame it
   * cannot address: it clears the screen and paints all of it on
   * every arrow key. That is the lag this interface was reported for.
   *
   * Omitted means "all of them", which is right for a list that is a
   * fixed part of the program.
   */
  visible?: number | undefined;
  /** What to show when there is nothing to choose from. */
  empty?: string | undefined;
}
