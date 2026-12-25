/** Where the cursor is: which level, and the row in each of them. */
export interface Nav {
  /**
   * 0 choosing the command, 1 what it acts on. Two, and no more.
   *
   * 🔴 LEVEL 0 HOLDS TWO CURSORS AT ONCE, which is why it is one
   * level and not two: the bar and the list under it are both on
   * screen and each has its own axis — ←→ move `type`, ↑↓ move `sub`.
   * There is nothing to step between, so Enter crosses the only
   * boundary left, into level 1.
   */
  col: number;
  /** Which entry of the bar — which kind of command. ←→ */
  type: number;
  /** Which item of the list under it. ↑↓ */
  sub: number;
  /** The row inside a list at level 1. ↑↓ */
  row: number;
}
