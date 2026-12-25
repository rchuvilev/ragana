/** The panel's own keys. Esc and Ctrl+O belong to the screen behind it. */
export const OPTIONS_HELP =
  '↑↓ field · ←→ change · type to set a value · Enter run · Ctrl+O or Esc close';

/** A choice shows which way it can be walked. */
export const CHOICE_MARK = { left: '‹ ', right: ' ›' } as const;

/** What a text field shows while it is empty: the command's own number. */
export const DEFAULT_MARK = (value: string): string => `${value} (default)`;
