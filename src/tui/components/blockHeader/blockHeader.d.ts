export interface BlockHeaderProps {
  /**
   * Where the cursor is, as names: `["Content", "Remove symlink"]`.
   *
   * One list is on screen at a time, so this is the only thing that
   * says what the list belongs to. Never empty — the first level
   * always contributes its own name.
   */
  path: readonly string[];
}
