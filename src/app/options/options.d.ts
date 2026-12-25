// How a search and an indexing run were asked for — the panel, before
// it becomes flags.
//
// 🔴 EVERY VALUE THAT MEANS "LEAVE IT TO THE CLI" IS EMPTY OR THE
// CLI'S OWN DEFAULT, and such a value produces NO FLAG. That is what
// keeps this from becoming a second set of defaults: `k: ''` is not
// five, it is "whatever the command decides", and the day the command
// decides differently the panel follows without being edited.

export type SearchMode = 'hybrid' | 'vector' | 'lexical';
export type AsrModel = 'tiny' | 'base' | 'small';

export interface SearchOptions {
  mode: SearchMode;
  /** How many citations. '' — the command's own number. */
  k: string;
  /** The cosine floor for the meaning arm. '' — the command's own. */
  minScore: string;
  /** How big the agent block may get. '' — the command's own. */
  maxChars: string;
}

/**
 * 🔴 THESE ARE SAVED, and `--status --json` is where they come from.
 * They describe the corpus rather than a run, so the panel writes them
 * back through `--settings` the moment they change and the shape here
 * is the shape the CLI stores.
 */
export interface IndexOptions {
  /** Transcribe audio and video. */
  media: boolean;
  asr: AsrModel;
  /** OCR languages, e.g. "rus+eng". '' — the command's own. */
  lang: string;
}

export interface Options {
  search: SearchOptions;
  index: IndexOptions;
}

/**
 * One editable line of the panel.
 *
 * The table is data rather than components: a row knows what it edits
 * and the renderer knows nothing about options, which is why adding a
 * flag is one entry and not one more widget.
 */
export interface Field {
  group: keyof Options;
  /** A key of the group's options object. */
  key: string;
  label: string;
  /** What the option does, in the words the command's help uses. */
  hint: string;
  kind: 'choice' | 'toggle' | 'text' | 'action';
  /** For `choice`: every value, in the order ← and → walk them. */
  choices?: readonly string[];
  /** For `text`: what the command does when the field is empty. */
  placeholder?: string;
  /**
   * For `text`: what may be typed into it.
   *
   * 🔴 THE FILTER IS ON THE KEYSTROKE, not on the value afterwards. A
   * field that accepts "abc" and complains later has already let the
   * person finish typing something the command will reject — and
   * `--k abc` reaches the CLI as NaN, where `Number(flags.k ?? 5)`
   * turns it into a `k` of NaN and the search returns nothing with no
   * explanation. What cannot be part of a valid value never arrives.
   *
   * The RANGE is a separate question and is answered in colour: `0`
   * is typeable on the way to `0.8`, so a half-written number must
   * not be refused — it is marked instead (`invalid`).
   */
  input?: 'int' | 'ratio' | 'langs';
  /**
   * For `text`: which of `--status --json`'s `defaults` to SHOW while
   * the field is empty.
   *
   * 🔴 THE NUMBER IS THE COMMAND'S AND IS NEVER WRITTEN HERE. "the
   * command decides" told nobody what it had decided; showing `5` from
   * a constant in this file would be the second place five lives. So
   * the panel renders what the CLI reported.
   */
  defaultOf?: 'k' | 'minScore' | 'maxChars';
}
