import type { Field, Options } from './options.d';

/**
 * 🔴 THE DEFAULTS ARE THE COMMAND'S, SPELLED AS "UNSET".
 *
 * `mode: 'hybrid'` and the empty strings are exactly what the CLI does
 * with no flags, and `searchFlags` turns all of them into nothing. A
 * panel that spelled the number itself would be a second place it
 * lives; what the command decided is SHOWN instead, read out of
 * `--status --json` (see `Field.defaultOf`).
 *
 * ⚠️ THE INDEXING HALF IS A BOOTSTRAP AND NOT A DEFAULT. Those values
 * are saved per project and arrive with the first `--status`, which
 * runs at startup; these are what the panel holds for the fraction of
 * a second before it answers. The real ones are
 * `DEFAULT_INDEX_SETTINGS` in `src/cli/projects.ts`.
 */
export const DEFAULT_OPTIONS: Options = {
  search: {
    mode: 'hybrid',
    k: '',
    minScore: '',
    maxChars: '',
  },
  index: {
    media: true,
    asr: 'base',
    lang: '',
  },
};

/** The panel, in order. The headings come from the group. */
export const FIELDS: readonly Field[] = [
  {
    group: 'search',
    key: 'mode',
    label: 'mode',
    hint: 'both arms, meaning only, or words only',
    kind: 'choice',
    choices: ['hybrid', 'vector', 'lexical'],
  },
  {
    group: 'search',
    key: 'k',
    label: 'citations',
    hint: 'how many excerpts come back',
    kind: 'text',
    input: 'int',
    defaultOf: 'k',
  },
  {
    group: 'search',
    key: 'minScore',
    label: 'min score',
    hint: 'cosine floor for the meaning arm — between 0 and 1',
    kind: 'text',
    input: 'ratio',
    defaultOf: 'minScore',
  },
  {
    group: 'search',
    key: 'maxChars',
    label: 'block size',
    hint: 'characters an agent block may hold',
    kind: 'text',
    input: 'int',
    defaultOf: 'maxChars',
  },
  {
    group: 'index',
    key: 'media',
    label: 'speech',
    hint: 'transcribe audio and video (slow, whisper is fetched)',
    kind: 'toggle',
  },
  {
    group: 'index',
    key: 'asr',
    label: 'speech model',
    hint: 'bigger is better and slower — only base is installed locally',
    kind: 'choice',
    choices: ['tiny', 'base', 'small'],
  },
  {
    group: 'index',
    key: 'lang',
    label: 'ocr languages',
    hint: 'e.g. rus+eng — tesseract needs the packs installed',
    kind: 'text',
    input: 'langs',
    placeholder: 'rus+eng',
  },
  {
    group: 'search',
    key: 'reset',
    label: 'reset to defaults',
    hint: 'Enter puts every field back to what the command does',
    kind: 'action',
  },
];

export const GROUP_TITLE: Record<keyof Options, string> = {
  search: 'SEARCH',
  index: 'INDEXING',
};
